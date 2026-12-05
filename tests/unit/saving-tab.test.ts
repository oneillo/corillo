// Saving an open document (src/renderer/saving.ts): what decides whether the
// person's words reach the file. It was inside the tab's class, reached only
// through the whole window (make-better-3.md row 52, the review of Batch 21,
// S21-45). Here it runs on a stand-in tab and a stand-in app: each hold, a
// save that fails, a save the safety net holds back, and closing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SaveCheck } from "../../src/core/write-check";
import type { CloseChoice, RenameResult, SaveResult } from "../../src/preload/preload";
import { HELD_BACK_NOTICE, Saving, type SavingTab } from "../../src/renderer/saving";

const ON_DISK = "The plan, as saved.\n";

/** A stand-in tab with its document's text, and a stand-in app that records what it was asked. */
function tabWith(start = ON_DISK) {
  let text = start;
  const said: string[] = [];
  const writes: { text: string; force: boolean }[] = [];
  const kept: string[] = [];
  /** What the app answers to the next saves (each is "saved" when none is left); a function is called when the save comes. */
  const results: (SaveResult | Promise<SaveResult> | (() => Promise<SaveResult>))[] = [];
  const answers: CloseChoice[] = [];
  let saveAs: RenameResult | { problem: string } | null = null;
  let net: (text: string) => SaveCheck = (t) => ({ ok: true, text: t, repaired: 0 });
  const banner = { shown: false, message: "", first: "", second: "" };
  const notices: string[] = [];
  const write = (t: string, force: boolean) => {
    writes.push({ text: t, force });
    const next = results.shift() ?? ({ ok: true } as SaveResult);
    return typeof next === "function" ? next() : Promise.resolve(next);
  };
  const tab: SavingTab = {
    id: "doc-1",
    api: {
      save: (_id, t) => write(t, false),
      forceSave: (_id, t) => write(t, true),
      saveAs: async (_id, t) => {
        said.push(`save as: ${t}`);
        return saveAs;
      },
      acceptDisk: async (_id, t) => void said.push(`disk is: ${t}`),
      keepRecovery: async (_id, t) => {
        kept.push(t);
        return true;
      },
      discardRecovery: async () => void said.push("recovery discarded"),
      askConflict: async () => {
        said.push("asked: conflict");
        return (answers.shift() ?? "cancel") as "mine" | "theirs" | "cancel";
      },
      askBeforeClose: async (_id, kind, problem) => {
        said.push(`asked: ${kind}${problem ? ` (${problem})` : ""}`);
        return answers.shift() ?? "cancel";
      },
    },
    text: () => text,
    netted: (t) => net(t),
    // As the tab's load: what's on disk is shown, and counts as saved.
    load: (t) => {
      saving.onDisk(t);
      text = t;
      saving.setStatus("saved");
      said.push(`shown from disk: ${t}`);
    },
    loadKeepingPlace: (t) => tab.load(t),
    show: (t) => {
      text = t;
      said.push(`shown: ${t}`);
    },
    atNewPlace: (result) => void said.push(`now at ${result.info.filePath}`),
    close: () => void said.push("tab closed"),
    focus: () => void said.push("back to writing"),
    changed: () => undefined,
    saveSet: () => undefined,
    showHold: (message, first, second) => Object.assign(banner, { shown: true, message, first, second }),
    hideHold: () => void (banner.shown = false),
    notice: {
      show: (t) => void notices.push(t),
      hideIf: (startOf) => {
        const at = notices.findIndex((n) => n.startsWith(startOf));
        if (at >= 0) notices.splice(at, 1);
      },
    },
  };
  const saving = new Saving(tab);
  saving.onDisk(start); // as the tab does when it opens the document
  return {
    saving,
    said,
    writes,
    kept,
    results,
    answers,
    banner,
    notices,
    /** The person types: the text changes, and the save is set going. */
    type(t: string) {
      text = t;
      saving.schedule();
    },
    setText: (t: string) => void (text = t),
    netRefuses: (lost: string[]) => (net = () => ({ ok: false, keep: "every word kept", lost })),
    netLetsThrough: () => (net = (t) => ({ ok: true, text: t, repaired: 0 })),
    /** The net writes the text another way (the same words): what the file gets isn't the page's own text. */
    netRepairs: () => (net = (t) => ({ ok: true, text: `${t}(written another way)\n`, repaired: 1 })),
    saveAsGives: (result: typeof saveAs) => (saveAs = result),
  };
}

const placed = (filePath: string): RenameResult =>
  ({ info: { id: "doc-1", name: "plan.md", filePath, dirUrl: "file:///new/" }, oldDirUrl: "file:///old/", movedImages: null }) as unknown as RenameResult;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("autosave", () => {
  it("saves a moment after typing stops, and says so", async () => {
    const t = tabWith();
    t.type("The plan, changed.\n");
    expect(t.saving.status).toBe("pending");
    expect(t.saving.label()).toBe("Saving…");
    await vi.advanceTimersByTimeAsync(399);
    expect(t.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.writes).toEqual([{ text: "The plan, changed.\n", force: false }]);
    expect(t.saving.status).toBe("saved");
    expect(t.saving.label()).toBe("Saved");
  });

  it("typing puts the save off, but never for more than 1.6 seconds, so a crash can't take much", async () => {
    const t = tabWith();
    for (let ms = 0; ms <= 1800; ms += 300) {
      t.type(`Typed at ${ms} ms.\n`);
      await vi.advanceTimersByTimeAsync(ms === 1800 ? 0 : 300);
    }
    expect(t.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(100); // 1,900 ms: the timer set at 1,500 ms, never put off again
    expect(t.writes).toEqual([{ text: "Typed at 1800 ms.\n", force: false }]);
  });

  it("with nothing changed, saving writes nothing", async () => {
    const t = tabWith();
    await t.saving.saveNow();
    expect(t.writes).toEqual([]);
    expect(t.saving.status).toBe("saved");
  });

  it("typed again while saving: still to save, and saved next time", async () => {
    const t = tabWith();
    let finish!: (r: SaveResult) => void;
    t.results.push(new Promise<SaveResult>((r) => (finish = r)));
    t.type("First.\n");
    await vi.advanceTimersByTimeAsync(400);
    t.setText("First. Second.\n");
    finish({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.saving.status).toBe("pending");
    expect(t.saving.allSaved()).toBe(false);
    await t.saving.saveNow();
    expect(t.writes.map((w) => w.text)).toEqual(["First.\n", "First. Second.\n"]);
    expect(t.saving.allSaved()).toBe(true);
  });

  it("nothing is left waiting once the tab closes", async () => {
    const t = tabWith();
    t.type("Typed just before closing.\n");
    t.saving.destroy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.writes).toEqual([]);
  });
});

describe("a save that fails", () => {
  it("says why, keeps the words safe, and tries again every 5 seconds until it works", async () => {
    const t = tabWith();
    t.results.push({ ok: false, problem: "the disk is full" });
    t.type("Words that must not be lost.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.saving.status).toBe("error");
    expect(t.saving.label()).toBe("Not saved: the disk is full. Trying again…");
    expect(t.kept).toEqual(["Words that must not be lost.\n"]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.writes).toHaveLength(2);
    expect(t.saving.status).toBe("saved");
  });

  it("a save that throws is a failed save too", async () => {
    const t = tabWith();
    t.results.push(() => Promise.reject(new Error("no answer")));
    t.type("Changed.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.saving.label()).toBe("Not saved: something went wrong saving. Trying again…");
  });

  it("asks before closing, and closes without saving only if the person says so", async () => {
    const t = tabWith();
    t.results.push({ ok: false, problem: "the disk is full" }, { ok: false, problem: "the disk is full" });
    t.type("Changed.\n");
    t.answers.push("discard");
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.said).toEqual(["asked: problem (the disk is full)", "recovery discarded"]);
  });
});

describe("a save the safety net holds back", () => {
  it("writes nothing, keeps every word, says once which words, and doesn't try again on a timer", async () => {
    const t = tabWith();
    t.netRefuses(["alpha", "beta"]);
    t.type("A page the file would lose words of.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.writes).toEqual([]);
    expect(t.saving.status).toBe("error");
    expect(t.saving.label()).toBe("Not saved: the file would have lost words");
    expect(t.kept).toEqual(["every word kept"]);
    expect(t.notices).toEqual([`${HELD_BACK_NOTICE} ("alpha", "beta").`]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.writes).toEqual([]);
  });

  it("the notice goes once a save gets through", async () => {
    const t = tabWith();
    t.netRefuses([]);
    t.type("Held back.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.notices).toHaveLength(1);
    t.netLetsThrough();
    t.type("Fixed.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.notices).toEqual([]);
    expect(t.saving.status).toBe("saved");
  });

  // The review of Batch 27, B27-5: the page's own text is what counts as saved, not the net's repaired copy.
  it("a save the net repairs counts the page's text as saved: nothing is written again", async () => {
    const t = tabWith();
    t.netRepairs();
    t.type("Repaired on the way.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.writes).toEqual([{ text: "Repaired on the way.\n(written another way)\n", force: false }]);
    expect(t.saving.status).toBe("saved");
    expect(t.saving.allSaved()).toBe(true);
    await t.saving.saveNow();
    expect(t.writes).toHaveLength(1);
  });

  it("before closing, it's asked about in its own words", async () => {
    const t = tabWith();
    t.netRefuses(["alpha"]);
    t.type("Held back.\n");
    t.answers.push("cancel");
    expect(await t.saving.beforeClose()).toBe(false);
    expect(t.said).toEqual(["asked: held-back (the file would have lost words)"]);
  });
});

describe("changed outside Corillo", () => {
  it("to the same words: counts as saved", () => {
    const t = tabWith();
    t.setText("Both say this.\n");
    t.saving.changedOnDisk("Both say this.\n");
    expect(t.saving.status).toBe("saved");
    expect(t.said).toEqual(["disk is: Both say this.\n", "recovery discarded"]);
  });

  it("with nothing unsaved here: the new version is shown", () => {
    const t = tabWith();
    t.saving.changedOnDisk("Their version.\n");
    expect(t.said[0]).toBe("shown from disk: Their version.\n");
    expect(t.banner.shown).toBe(false);
  });

  // B27-5: a save set going, even for words that came back to what's saved, is an edit not saved yet.
  it("with a save set going: the new version isn't shown over it; saving waits for the person to choose", () => {
    const t = tabWith();
    t.type("Typed.\n");
    t.type(ON_DISK); // typed back to what's saved, the save still set going
    t.saving.changedOnDisk("Their version.\n");
    expect(t.said).not.toContain("shown from disk: Their version.\n");
    expect(t.saving.status).toBe("conflict");
    expect(t.banner.shown).toBe(true);
  });

  it("with edits not saved yet: saving waits for the person to choose, and their edits are kept safe meanwhile", async () => {
    const t = tabWith();
    t.type("My version.\n");
    t.saving.changedOnDisk("Their version.\n");
    expect(t.saving.status).toBe("conflict");
    expect(t.saving.label()).toBe("Not saved: changed outside Corillo");
    expect(t.banner).toEqual({
      shown: true,
      message: "This document was changed outside Corillo while you had edits that weren't saved yet.",
      first: "Keep my version",
      second: "Use the other version",
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(t.writes).toEqual([]);
    expect(t.kept).toEqual(["My version.\n"]);
  });

  it("keep my version: saved over theirs", async () => {
    const t = tabWith();
    t.type("My version.\n");
    t.saving.changedOnDisk("Their version.\n");
    await t.saving.choose(true);
    expect(t.said).toEqual(["disk is: Their version.\n", "back to writing"]);
    expect(t.writes).toEqual([{ text: "My version.\n", force: false }]);
    expect(t.banner.shown).toBe(false);
    expect(t.saving.status).toBe("saved");
  });

  it("use the other version: theirs is shown, and the kept edits go", async () => {
    const t = tabWith();
    t.type("My version.\n");
    t.saving.changedOnDisk("Their version.\n");
    await t.saving.choose(false);
    expect(t.said).toEqual(["disk is: Their version.\n", "shown from disk: Their version.\n", "recovery discarded", "back to writing"]);
    expect(t.writes).toEqual([]);
    expect(t.saving.status).toBe("saved");
  });

  it("found by a save: the same hold", async () => {
    const t = tabWith();
    t.results.push({ ok: false, diskText: "Their version.\n" });
    t.type("My version.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.saving.status).toBe("conflict");
    expect(t.kept).toEqual(["My version.\n"]);
  });

  it("changed again just after a save: taken in as any outside change, never written over", async () => {
    const t = tabWith();
    t.results.push({ ok: true, changedAfter: "Another app's version.\n" });
    t.type("Mine.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.said).toContain("shown from disk: Another app's version.\n");
    expect(t.writes).toHaveLength(1);
  });

  it("before closing, the conflict is asked about", async () => {
    const t = tabWith();
    t.type("My version.\n");
    t.saving.changedOnDisk("Their version.\n");
    t.answers.push("mine");
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.said).toEqual(["asked: conflict", "disk is: Their version.\n"]);
    expect(t.writes).toEqual([{ text: "My version.\n", force: false }]);
  });
});

describe("the file missing", () => {
  it("says why, offers to save it where it was or somewhere else, and keeps the edits safe", async () => {
    const t = tabWith();
    t.saving.missing("deleted");
    expect(t.saving.status).toBe("missing");
    expect(t.saving.label()).toBe("Not saved: the file was deleted");
    expect(t.banner).toMatchObject({ shown: true, message: "This document was deleted outside Corillo. Your text is still here.", first: "Save it where it was", second: "Save somewhere else…" });
    t.type("Typed while it's missing.\n");
    expect(t.saving.status).toBe("missing");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.writes).toEqual([]);
    expect(t.kept).toEqual(["Typed while it's missing.\n"]);
  });

  it("an unknown reason and a drive away each say so", () => {
    const t = tabWith();
    t.saving.missing();
    expect(t.saving.label()).toBe("Not saved: the file was moved or deleted");
    t.saving.missing("away");
    expect(t.saving.label()).toBe("Not saved: its drive or cloud folder isn't available");
  });

  it("save it where it was: written there even though it's gone", async () => {
    const t = tabWith();
    t.setText("Mine.\n");
    t.saving.missing("deleted");
    await t.saving.choose(true);
    expect(t.writes).toEqual([{ text: "Mine.\n", force: true }]);
    expect(t.banner.shown).toBe(false);
    expect(t.saving.status).toBe("saved");
  });

  it("back where it was: what waited is saved", async () => {
    const t = tabWith();
    t.saving.missing("away");
    t.type("Typed meanwhile.\n");
    t.saving.found();
    expect(t.banner.shown).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(t.writes).toEqual([{ text: "Typed meanwhile.\n", force: false }]);
    expect(t.saving.status).toBe("saved");
  });

  it("found by a save: the same hold", async () => {
    const t = tabWith();
    t.results.push({ ok: false, missing: true });
    t.type("Mine.\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(t.saving.status).toBe("missing");
  });

  it("moved outside Corillo: a save that waited goes to its new place", async () => {
    const t = tabWith();
    t.results.push({ ok: false, problem: "the folder can't be written" });
    t.type("Mine.\n");
    await vi.advanceTimersByTimeAsync(400);
    t.saving.moved();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.writes).toHaveLength(2);
    expect(t.saving.status).toBe("saved");
  });
});

describe("the file in the Trash", () => {
  it("offers to save it somewhere else or close", async () => {
    const t = tabWith();
    t.saving.trashed();
    expect(t.saving.label()).toBe("Not saved: the file is in the Trash");
    expect(t.banner).toMatchObject({ shown: true, message: "This document was moved to the Trash. Your latest changes are only here.", first: "Save somewhere else…", second: "Close" });
    t.results.push({ ok: false, missing: true });
    await t.saving.choose(false); // Close
    expect(t.said).toEqual(["tab closed"]);
    expect(t.saving.status).toBe("trashed");
  });

  it("a save on its way as the file went to the Trash, finding it missing, keeps saying it's in the Trash", async () => {
    const t = tabWith();
    let finish!: (r: SaveResult) => void;
    t.results.push(new Promise<SaveResult>((r) => (finish = r)));
    t.type("Typed just before.\n");
    await vi.advanceTimersByTimeAsync(400);
    t.saving.trashed();
    finish({ ok: false, missing: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.saving.status).toBe("trashed");
    expect(t.banner).toMatchObject({ first: "Save somewhere else…", second: "Close" });
  });

  it("save somewhere else: the document lives there from then on", async () => {
    const t = tabWith();
    t.setText("Mine.\n");
    t.saving.trashed();
    t.saveAsGives(placed("/new/plan.md"));
    await t.saving.choose(true);
    expect(t.said).toEqual(["save as: Mine.\n", "now at /new/plan.md", "back to writing"]);
    expect(t.saving.status).toBe("saved");
    expect(t.banner.shown).toBe(false);
  });

  it("save somewhere else cancelled: nothing changes", async () => {
    const t = tabWith();
    t.setText("Mine.\n");
    t.saving.trashed();
    t.saveAsGives(null);
    await t.saving.choose(true);
    expect(t.saving.status).toBe("trashed");
    expect(t.banner.shown).toBe(true);
  });

  it("before closing, Save As cancelled keeps the tab open", async () => {
    const t = tabWith();
    t.setText("Mine.\n");
    t.saving.trashed();
    t.saveAsGives(null);
    t.answers.push("save-as");
    expect(await t.saving.beforeClose()).toBe(false);
    expect(t.said).toEqual(["asked: trashed (the file is in the Trash)", "save as: Mine.\n"]);
  });
});

describe("edits brought back after Corillo closed", () => {
  it("the same as the file: nothing to bring back", () => {
    const t = tabWith();
    t.saving.recovered(ON_DISK);
    expect(t.said).toEqual(["recovery discarded"]);
    expect(t.banner.shown).toBe(false);
  });

  it("different: shown, and saving waits for the person to keep them or not", async () => {
    const t = tabWith();
    t.saving.recovered("Edits from before the crash.\n");
    expect(t.said).toEqual(["shown: Edits from before the crash.\n"]);
    expect(t.saving.status).toBe("recovered");
    expect(t.saving.label()).toBe("Not saved: brought back after Corillo closed");
    expect(t.banner).toMatchObject({ first: "Keep my changes", second: "Use the saved version" });
    await t.saving.choose(true);
    expect(t.writes).toEqual([{ text: "Edits from before the crash.\n", force: false }]);
    expect(t.saving.status).toBe("saved");
  });

  it("use the saved version: the file's text comes back", async () => {
    const t = tabWith();
    t.saving.recovered("Edits from before the crash.\n");
    await t.saving.choose(false);
    expect(t.said).toContain(`shown from disk: ${ON_DISK}`);
    expect(t.writes).toEqual([]);
  });
});

describe("closing", () => {
  it("with everything saved: closes without asking", async () => {
    const t = tabWith();
    expect(t.saving.allSaved()).toBe(true);
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.said).toEqual([]);
  });

  it("with a save waiting: saves first", async () => {
    const t = tabWith();
    t.type("Last words.\n");
    expect(t.saving.allSaved()).toBe(false);
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.writes).toEqual([{ text: "Last words.\n", force: false }]);
  });

  // B27-5: a save still on its way isn't everything saved, even when the words are back to what's on disk.
  it("with a save on its way: not everything is saved yet", async () => {
    const t = tabWith();
    let finish!: (r: SaveResult) => void;
    t.results.push(new Promise<SaveResult>((r) => (finish = r)));
    t.type("On its way.\n");
    await vi.advanceTimersByTimeAsync(400);
    t.setText(ON_DISK); // undone while the save is on its way
    expect(t.saving.allSaved()).toBe(false);
    finish({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
  });

  // B27-5: typed while the last save before closing was on its way: saved again before it closes.
  it("typed while the save before closing was on its way: saved again, then closes", async () => {
    const t = tabWith();
    t.type("Last words.\n");
    t.results.push(async () => {
      t.setText("Last words, and more.\n");
      return { ok: true };
    });
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.writes.map((w) => w.text)).toEqual(["Last words.\n", "Last words, and more.\n"]);
  });

  it("while the file is missing: saved where it was, if the person says so", async () => {
    const t = tabWith();
    t.setText("Mine.\n");
    t.saving.missing("deleted");
    t.answers.push("here");
    expect(await t.saving.beforeClose()).toBe(true);
    expect(t.said).toEqual(["asked: missing (the file was deleted)"]);
    expect(t.writes).toEqual([{ text: "Mine.\n", force: true }]);
  });
});
