// Saving an open document: what decides whether the person's words reach the
// file. Autosave a moment after typing stops, a save that fails tried again,
// the safety net's held-back save, and the four holds where saving waits for
// the person to choose (changed outside, missing, in the Trash, brought back).
// The tab (doc-tab.ts) gives it the text, the safety net and ways to show
// other text; nothing here touches the page, so it's checked without a window
// (tests/unit/saving-tab.test.ts).
import type { SaveCheck } from "../core/write-check";
import type { CloseChoice, CorilloApi, MissingKind, RenameResult, SaveResult } from "../preload/preload";

const SAVE_DELAY_MS = 400;
const SAVE_AT_LEAST_EVERY_MS = 1600;
const RETRY_MS = 5000;
/** The status bar's reason when the safety net held a save back (roadmap Batch 14, item 1). */
const HELD_BACK = "the file would have lost words";
export const HELD_BACK_NOTICE = "Corillo didn't save your latest changes: the file would have lost some of your words";

export type SaveState = "saved" | "pending" | "conflict" | "missing" | "trashed" | "recovered" | "error";

/** Why saving waits for the person to choose, and what the notice offers. */
type Hold = "conflict" | "missing" | "trashed" | "recovered";
const HOLDS: Record<Hold, { message: string; first: string; second: string }> = {
  conflict: {
    message: "This document was changed outside Corillo while you had edits that weren't saved yet.",
    first: "Keep my version",
    second: "Use the other version",
  },
  recovered: {
    message: "Corillo brought back changes to this document that weren't saved when it last closed.",
    first: "Keep my changes",
    second: "Use the saved version",
  },
  missing: {
    message: "This document was moved or deleted outside Corillo. Your text is still here.",
    first: "Save it where it was",
    second: "Save somewhere else…",
  },
  trashed: {
    message: "This document was moved to the Trash. Your latest changes are only here.",
    first: "Save somewhere else…",
    second: "Close",
  },
};

/** Why the file can't be found, in the notice and the status bar. */
const MISSING: Record<MissingKind, { message: string; problem: string }> = {
  deleted: { message: "This document was deleted outside Corillo. Your text is still here.", problem: "the file was deleted" },
  away: {
    message: "The drive or cloud folder this document is on isn't available. Your text is still here.",
    problem: "its drive or cloud folder isn't available",
  },
  unknown: { message: HOLDS.missing.message, problem: "the file was moved or deleted" },
};

/** What saving uses of the tab it's in. */
export interface SavingTab {
  readonly id: string;
  readonly api: Pick<CorilloApi, "save" | "forceSave" | "saveAs" | "acceptDisk" | "keepRecovery" | "discardRecovery" | "askConflict" | "askBeforeClose">;
  /** The document's Markdown now, with what's typed in either view. */
  text(): string;
  /** The safety net's check of the text a save would write (see DocTab.netted). */
  netted(text: string): SaveCheck;
  /** Show text that is what's on disk (DocTab.load, which tells saving so through onDisk). */
  load(text: string): void;
  /** Show the file's new text, keeping the person's place (an outside change, nothing unsaved here). */
  loadKeepingPlace(text: string): void;
  /** Show text that isn't saved, without changing what counts as saved (edits brought back). */
  show(text: string): void;
  /** Saved somewhere else: the document lives there now (DocTab.atNewPlace), and the window hears of its new name. */
  atNewPlace(result: RenameResult): void;
  /** Close the tab, as the person would. */
  close(): void;
  /** The keyboard back to writing. */
  focus(): void;
  /** The save status changed: the window hears of it. */
  changed(): void;
  /** A save was set going or put off (counted for tests: for-tests.ts, savesSet). */
  saveSet(): void;
  /** The notice above the page while saving waits for the person, with its two buttons (they call choose). */
  showHold(message: string, first: string, second: string): void;
  hideHold(): void;
  /** The page's notice that a save was held back (file-notice.ts). */
  readonly notice: { show(text: string, detail: string): void; hideIf(start: string): void };
}

export class Saving {
  private state: SaveState = "saved";
  private savedText = "";
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the edits waiting for the save timer began. */
  private pendingSince = 0;
  private saving: Promise<boolean> | null = null;
  /** Saving waits for the person: see HOLDS. */
  private hold: Hold | null = null;
  /** The other version, for a conflict or brought-back changes. */
  private conflictText: string | null = null;
  /** Why the last save failed, in plain words, while Corillo keeps trying. */
  private problemNow: string | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly tab: SavingTab) {}

  get status(): SaveState {
    return this.state;
  }

  private get problem(): string | null {
    return this.problemNow;
  }
  /** The one place it changes: the held-back notice goes once a save is held back no longer, whatever comes next (B14-05). */
  private set problem(problem: string | null) {
    if (this.problemNow === HELD_BACK && problem !== HELD_BACK) this.tab.notice.hideIf(HELD_BACK_NOTICE);
    this.problemNow = problem;
  }

  /** The text is what's on disk now (read again, or an outside change shown as an edit): nothing waits, nothing failed. */
  onDisk(text: string): void {
    this.savedText = text;
    this.release();
    this.problem = null;
  }

  /** Save soon. `tell`: tell the window the status changed (unless the caller is about to). */
  schedule(tell = true): void {
    this.tab.saveSet();
    const status = this.hold ?? (this.problem ? "error" : "pending");
    if (tell) this.setStatus(status);
    else this.state = status;
    if (this.saveTimer) {
      // Typing postpones the save, but never for long, so a crash can't take much.
      if (Date.now() - this.pendingSince >= SAVE_AT_LEAST_EVERY_MS) return;
      clearTimeout(this.saveTimer);
    } else this.pendingSince = Date.now();
    this.saveTimer = setTimeout(() => void this.saveNow(), SAVE_DELAY_MS);
  }

  async saveNow(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    while (this.saving) await this.saving;
    const text = this.tab.text();
    if (this.hold) {
      // Waiting for the person to choose; meanwhile the edits are kept safe (as the safety net would write them).
      if (text !== this.savedText) {
        const net = this.tab.netted(text);
        this.keepRecovery(net.ok ? net.text : net.keep);
      }
      return;
    }
    if (text === this.savedText) {
      this.problem = null;
      this.setStatus("saved");
      return;
    }
    await this.write(text, false);
  }

  /**
   * Write the text to the file (forced: even if it changed or went away).
   * If that can't be done, the text stays here, the status bar says why,
   * the edits are kept in Corillo's data folder, and Corillo tries again.
   */
  private async write(text: string, force: boolean): Promise<boolean> {
    const api = this.tab.api;
    const net = this.tab.netted(text);
    if (!net.ok) return this.heldBack(net);
    const saving = (async () => {
      let result: SaveResult;
      try {
        result = await (force ? api.forceSave(this.tab.id, net.text) : api.save(this.tab.id, net.text));
      } catch {
        result = { ok: false, problem: "something went wrong saving" };
      }
      if (result.ok) {
        // (Repaired, the file holds the same words written another way: the page's own text still counts as saved.)
        this.savedText = text;
        this.problem = null; // (saved now: the held-back notice goes)
        if (force) this.release();
        this.setStatus(this.tab.text() === text ? "saved" : "pending");
        // Changed again in the moment after (a cloud folder, another app): taken in as any outside change, never written over.
        if (result.changedAfter !== undefined) this.changedOnDisk(result.changedAfter);
        return true;
      }
      if ("diskText" in result) this.holdFor("conflict", result.diskText);
      else if ("missing" in result) {
        if (this.hold !== "trashed" && this.hold !== "missing") this.holdFor("missing");
      }
      else {
        this.problem = result.problem;
        this.setStatus(this.hold ?? "error");
        if (!this.hold) this.retryTimer = setTimeout(() => void this.saveNow(), RETRY_MS);
      }
      this.keepRecovery(net.text);
      return false;
    })();
    this.saving = saving;
    try {
      return await saving;
    } finally {
      if (this.saving === saving) this.saving = null;
    }
  }

  private keepRecovery(text: string): void {
    this.tab.api.keepRecovery(this.tab.id, text).catch(() => undefined);
  }

  /**
   * A save the net held back: the file stays as it was, the words stay here
   * and in the edits kept for recovery (as after a crash), and one notice
   * says so. Never a dialog: typing goes on, and each change tries again.
   */
  heldBack(net: Extract<SaveCheck, { ok: false }>, more = ""): false {
    this.problem = HELD_BACK;
    this.setStatus(this.hold ?? "error");
    this.keepRecovery(net.keep);
    const words = [...new Set(net.lost)];
    const named = words.length ? ` (${words.slice(0, 5).map((w) => `"${w}"`).join(", ")}${words.length > 5 ? " and more" : ""})` : "";
    this.tab.notice.show(
      `${HELD_BACK_NOTICE}${named}.`,
      `${more ? more + " " : ""}They're safe here, and come back if Corillo closes. To keep a copy as well, select everything on the page, copy it and paste it into another document.`,
    );
    return false;
  }

  /** The file changed outside Corillo (another app, or an agent writing it). */
  changedOnDisk(diskText: string): void {
    const api = this.tab.api;
    const mine = this.tab.text();
    if (mine === diskText) {
      this.savedText = diskText;
      this.release();
      this.problem = null;
      void api.acceptDisk(this.tab.id, diskText);
      void api.discardRecovery(this.tab.id);
      this.setStatus("saved");
    } else if (mine === this.savedText && !this.saveTimer) {
      this.tab.loadKeepingPlace(diskText); // nothing unsaved here: show the new version
      void api.acceptDisk(this.tab.id, diskText);
      void api.discardRecovery(this.tab.id);
    } else {
      this.holdFor("conflict", diskText);
    }
  }

  /** The file was deleted outside Corillo, or can't be found. */
  missing(kind: MissingKind = "unknown"): void {
    this.problem = MISSING[kind].problem;
    this.holdFor("missing", null, MISSING[kind].message);
  }

  /** The file was renamed or moved outside Corillo, and the tab follows it: a save that waited for the file goes to its new place now. */
  moved(): void {
    if (!this.hold && (this.state === "error" || this.tab.text() !== this.savedText)) void this.saveNow();
  }

  /** Everything is saved, and nothing waits to be. */
  allSaved(): boolean {
    return !this.hold && !this.saveTimer && !this.saving && this.tab.text() === this.savedText;
  }

  /** The file was moved to the Trash while there were changes not saved: the tab stays, and says so. */
  trashed(): void {
    this.problem = "the file is in the Trash";
    this.holdFor("trashed");
  }

  /** The file is back where it was (the move was undone, or put back from the Trash). */
  found(): void {
    if (this.hold !== "missing" && this.hold !== "trashed") return;
    this.release();
    this.problem = null;
    if (this.tab.text() !== this.savedText) this.schedule();
    else this.setStatus("saved");
  }

  /** Edits that weren't saved when Corillo last closed: shown, for the person to keep or not. */
  recovered(text: string): void {
    const onDisk = this.savedText;
    if (text === onDisk) {
      void this.tab.api.discardRecovery(this.tab.id);
      return;
    }
    this.tab.show(text);
    this.holdFor("recovered", onDisk);
  }

  private holdFor(kind: Hold, otherText: string | null = null, message = HOLDS[kind].message): void {
    this.hold = kind;
    if (otherText !== null) this.conflictText = otherText;
    const copy = HOLDS[kind];
    this.tab.showHold(message, copy.first, copy.second);
    this.setStatus(kind);
  }

  private release(): void {
    this.hold = null;
    this.conflictText = null;
    this.tab.hideHold();
  }

  /** The notice's first or second button. */
  async choose(first: boolean): Promise<void> {
    if (this.hold === "missing") await (first ? this.saveWhereItWas() : this.saveElsewhere());
    else if (this.hold === "trashed") {
      if (!first) return this.tab.close();
      await this.saveElsewhere();
    } else await this.resolveConflict(first);
    this.tab.focus(); // back to writing
  }

  private async resolveConflict(keepMine: boolean): Promise<void> {
    const diskText = this.conflictText;
    if (diskText === null) return;
    this.release();
    // What's on disk is now the version Corillo knows; mine is saved over it
    // the usual way, so a change made in the meantime still isn't lost.
    // (The kept copy of my edits stays until they're saved.)
    await this.tab.api.acceptDisk(this.tab.id, diskText);
    if (keepMine) {
      this.savedText = diskText;
      await this.saveNow();
    } else {
      this.tab.load(diskText);
      await this.tab.api.discardRecovery(this.tab.id);
    }
  }

  private async saveWhereItWas(): Promise<boolean> {
    return this.write(this.tab.text(), true);
  }

  /** Save to a place the person chooses; the document lives there from then on. */
  private async saveElsewhere(): Promise<boolean> {
    const text = this.tab.text();
    const net = this.tab.netted(text);
    if (!net.ok) return this.heldBack(net);
    const result = await this.tab.api.saveAs(this.tab.id, net.text);
    if (!result) return false;
    if ("problem" in result) {
      this.problem = result.problem;
      this.setStatus(this.hold ?? "error");
      return false;
    }
    this.release();
    this.problem = null;
    this.savedText = text;
    this.tab.atNewPlace(result); // picture addresses follow the new place
    this.setStatus(this.tab.text() === this.savedText ? "saved" : "pending");
    if (result.changedAfter !== undefined) this.changedOnDisk(result.changedAfter);
    return true;
  }

  /** Save before closing, asking the person what to do where it can't be done. False if they cancelled. */
  async beforeClose(): Promise<boolean> {
    const api = this.tab.api;
    for (let asked = 0; asked < 10; asked++) {
      try {
        await this.saveNow();
      } catch {
        // reported by the status below
      }
      if (!this.hold && !this.problem) {
        if (this.tab.text() === this.savedText) return true;
        continue; // typed while saving: save again
      }
      let choice: CloseChoice;
      if (this.hold === "conflict") choice = await api.askConflict(this.tab.id);
      // Held back by the safety net, no way of saving would work: its own question (B14-03).
      else if (this.problem === HELD_BACK && !this.tab.netted(this.tab.text()).ok) choice = await api.askBeforeClose(this.tab.id, "held-back", HELD_BACK);
      else choice = await api.askBeforeClose(this.tab.id, this.hold ?? "problem", this.problem ?? "");
      if (choice === "cancel") return false;
      if (choice === "discard") {
        await api.discardRecovery(this.tab.id);
        return true;
      }
      if (choice === "mine" || choice === "theirs") await this.resolveConflict(choice === "mine");
      else if (choice === "here") await this.saveWhereItWas();
      else if (choice === "save-as" && !(await this.saveElsewhere())) return false;
    }
    return false;
  }

  /** The tab is closing: no save or retry is left waiting. */
  destroy(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
  }

  setStatus(status: SaveState): void {
    this.state = status;
    this.tab.changed();
  }

  /** The status bar's words for the save status. */
  label(): string {
    switch (this.state) {
      case "saved":
        return "Saved";
      case "pending":
        return "Saving…";
      case "conflict":
        return "Not saved: changed outside Corillo";
      case "recovered":
        return "Not saved: brought back after Corillo closed";
      case "missing":
        return `Not saved: ${this.problem ?? "the file was moved or deleted"}`;
      case "trashed":
        return "Not saved: the file is in the Trash";
      case "error":
        // (A save the safety net held back is tried again at the next change, not on a timer.)
        if (this.problem === HELD_BACK) return `Not saved: ${HELD_BACK}`;
        return `Not saved: ${this.problem ?? "something went wrong"}. Trying again…`;
    }
  }
}
