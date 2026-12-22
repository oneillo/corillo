// The recent documents in the app: File > Open Recent, the start screen's
// cards, the Mac's own list, and documents moved while closed, followed. The
// list itself is kept in recent-list.ts, and the cards read in
// recent-cards.ts; this is what main.ts did around them (the review of Batch
// 21, S21-56). It runs without Electron: main.ts hands it the window's parts.
import * as fs from "node:fs";
import * as path from "node:path";
import type { MessageBoxOptions, OpenDialogOptions } from "electron";
import { shownName } from "../core/doc-names";
import type { AgentInfo } from "../renderer/comment-format";
import { homeDir } from "./agent-tools";
import { readText } from "./files";
import { tabAt, type OpenDoc } from "./doc-on-disk";
import { readStandings, type Standing } from "./doc-standing";
import { within } from "./open-tabs";
import { readRecentCards, START_SCREEN_CARDS, type RecentCard } from "./recent-cards";
import { RecentList, type RecentStore } from "./recent-list";
import type { DocumentStore } from "./store";
import { inTrash, movedTo, putAway } from "./whereabouts";

export interface RecentHost {
  docs: Map<string, OpenDoc>;
  /** Where the list is kept (recent.json in the data folder). */
  file: RecentStore;
  store: Pick<DocumentStore, "knownAt" | "moved" | "otherAt" | "isDocument" | "peek" | "onFoundMoved">;
  /** The agents on a document, for its card. */
  agentsOn(storeId: string): AgentInfo[];
  /** The Mac's own list of recent documents (Electron's app.addRecentDocument). */
  addRecentDocument(filePath: string): void;
  buildMenu(): void;
  /** The window's page, if it's there and ready. */
  page(): { send(channel: string, ...args: unknown[]): void } | null;
  /** While Corillo starts, the menus are built once, after the documents it opens with. */
  launching(): boolean;
  /** Answer one of the window's questions (ipcMain.handle). */
  handle(channel: string, answer: (...args: unknown[]) => unknown): void;
  openDocument(filePath: string): unknown;
  /** The person is told something, with the window as the box's parent (dialog.showMessageBox). */
  ask(options: MessageBoxOptions): Promise<{ response: number }>;
  /** The Mac's panel to choose a file (dialog.showOpenDialog). */
  chooseFile(options: OpenDialogOptions): Promise<{ canceled: boolean; filePaths: string[] }>;
  /** A document isn't opened without its comments and history: they can't be read right now, so say so. */
  cantReadRecords(filePath: string, err: unknown): void;
}

export interface RecentDocs {
  recent: RecentList;
  addRecent(filePath: string): void;
  replaceRecent(oldPath: string, newPath: string): void;
  recentChanged(): void;
  recheckRecent(): Promise<void>;
  followMoved(paths: string[]): Promise<Map<string, string>>;
  openRecent(filePath: string): Promise<void>;
  clearRecent(): void;
}

/** How long the cards, once read, wait for where their documents stand; after that they show without it, and it follows. */
const STANDING_GRACE_MS = 50;
/** How long the start screen waits to find documents moved while closed before calling them can't be found (they follow if found later). */
const FOLLOW_WAIT_MS = 1500;

/**
 * A document as Corillo's questions name it: as its tab does, without ".md" (roadmap Batch 11, F-24). Where
 * files are told apart ("There's already a file called plan.md there"), the full name stays.
 */
const named = (filePath: string) => shownName(path.basename(filePath));

/** Given its parts once, as main.ts starts (and by each unit test). */
export function setUpRecent(host: RecentHost): RecentDocs {
  const { docs, store } = host;
  const buildMenu = () => host.buildMenu();

  // Kept in memory (see recent-list.ts), so building the menus never waits on the disk.
  const recent = new RecentList(host.file);

  /** The recent list changed: the menus and the start screen show it again. */
  function recentChanged(): void {
    if (!host.launching()) buildMenu();
    host.page()?.send("app:recent-changed");
  }

  // Each document opened also goes on the Mac's own list of recent documents, which the Dock icon's menu and
  // Apple menu > Recent Items show, named by the Mac (with ".md"). Corillo never empties that list: not at
  // launch, nor when a document leaves Open Recent, nor with Clear Menu, so they keep his documents (review of
  // Batch 11, B11R-7, which undid F-24's Dock menu of Corillo's own and its emptying of the Mac's list).

  function addRecent(filePath: string): void {
    recent.add(filePath);
    if (process.platform === "darwin") host.addRecentDocument(filePath);
    recentChanged();
  }

  /** An open document renamed or moved: the Mac's list gets it where it is now too. */
  function replaceRecent(oldPath: string, newPath: string): void {
    recent.replace(oldPath, newPath);
    if (process.platform === "darwin") host.addRecentDocument(newPath);
    recentChanged();
  }

  let recheckingRecent: Promise<void> | null = null;
  /** Look again, without holding anything up, which recent documents are there (coming back to Corillo). */
  function recheckRecent(): Promise<void> {
    recheckingRecent ??= recent
      .recheck()
      .then((changed) => {
        if (changed) buildMenu();
      })
      .catch((err) => console.error("Couldn't look again at the recent documents.", err))
      .finally(() => (recheckingRecent = null));
    return recheckingRecent;
  }

  // The start screen's cards show missing documents too, so they can be taken off the list;
  // one found missing there leaves File > Open Recent at the same time.
  host.handle("app:recent-cards", async () => {
    let cards = await cardsWithStandings(recent.all().slice(0, START_SCREEN_CARDS));
    // Moved or renamed since: looked for by identity on disk, and shown where it is now.
    const missing = cards.filter((c) => c.state === "missing").map((c) => c.path);
    if (missing.length) {
      const finding = followMoved(missing);
      const found = await within(finding, FOLLOW_WAIT_MS);
      if (found?.size) cards = await cardsWithStandings(recent.all().slice(0, START_SCREEN_CARDS));
      else if (found === null) void finding.then((late) => late.size && recentChanged());
    }
    let changed = false;
    for (const card of cards) if (card.state === "missing") changed = recent.missing(card.path) || changed;
    if (changed) buildMenu();
    return cards;
  });
  host.handle("app:forget-recent", (_e, filePath: unknown) => {
    if (typeof filePath !== "string") return;
    recent.forget(filePath);
    recentChanged();
  });
  host.handle("app:clear-recent", () => clearRecent());

  function clearRecent(): void {
    recent.clear();
    recentChanged();
  }

  // Where each recent document stands, and recent documents moved while closed (roadmap Batch 4, item 3).

  /** Standings read too late for the cards they were for: the next look uses them, once. */
  let lateStandings: Map<string, Standing | null> | null = null;

  /** The cards for these documents, each with where it stands: read alongside them, and never holding them up for long. */
  async function cardsWithStandings(paths: string[]): Promise<RecentCard[]> {
    const late = lateStandings;
    lateStandings = null;
    const asking = paths.filter((p) => !late?.has(p));
    const standings = readStandings(asking, store, (id) => host.agentsOn(id)).catch(() => asking.map(() => null));
    const cards = await readRecentCards(paths, homeDir());
    const inTime = await within(standings, STANDING_GRACE_MS);
    if (!inTime) {
      void standings.then((s) => {
        lateStandings = new Map(asking.map((p, i) => [p, s[i]]));
        host.page()?.send("app:recent-changed");
      });
    }
    const by = new Map(late ?? []);
    inTime?.forEach((s, i) => by.set(asking[i], s));
    return cards.map((c) => (c.state === "ok" ? { ...c, standing: by.get(c.path) ?? null } : c));
  }

  /**
   * Recent documents not at their paths, looked for by their identity on disk
   * (all in one helper run). One moved or renamed while closed has what Corillo
   * keeps for it and its place on the list follow it, and Open Recent with
   * them. One in a Trash, or put away in a hidden or temporary
   * folder, isn't followed: it's gone, as if deleted. Says where each found went.
   */
  async function followMoved(paths: string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    try {
      const known = store.knownAt(paths);
      const open = new Set([...docs.values()].map((d) => d.storeId));
      const items = paths.flatMap((was, i) => {
        const k = known[i];
        return k && !open.has(k.id) ? [{ was, k }] : [];
      });
      if (!items.length) return found;
      const went = await movedTo(items.map(({ was, k }) => ({ was, id: { ino: k.ino, dev: k.dev } })));
      items.forEach(({ was, k }, i) => {
        const to = went[i];
        if (!to || !recent.all().includes(was)) return;
        // Moved over another document Corillo knows: the path wins, and this one counts as gone (F31-2).
        if (tabAt(to, undefined, docs.values()) || store.otherAt(to, k.id)) return;
        store.moved(k.id, to);
        recent.moved(was, to);
        found.set(was, to);
      });
    } catch (err) {
      console.error("Couldn't look for recent documents that moved.", err);
    }
    if (found.size && !host.launching()) buildMenu();
    return found;
  }

  // Found moved by the look after launch (or opened where it went): the recent list follows it, unless it's gone to a Trash or put away.
  store.onFoundMoved = (from, to) => {
    if (inTrash(to) || putAway(to, from) || !recent.moved(from, to)) return;
    recentChanged();
  };

  /**
   * Find it… on a card that can't be found: the person shows Corillo where the
   * document is now. The file chosen is checked to be that document (the same
   * file on disk, or the text Corillo last saved) before its comments and
   * history join it. Another file opens as itself, if the person still wants
   * it, and the card stays.
   */
  host.handle("app:find-recent", async (_e, filePath: unknown) => {
    if (typeof filePath !== "string" || !recent.all().includes(filePath)) return;
    const name = named(filePath);
    const { canceled, filePaths } = await host.chooseFile({
      message: `Choose ${name} where it is now.`,
      defaultPath: path.dirname(filePath),
      properties: ["openFile"],
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdown", "txt"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    const picked = !canceled && filePaths[0] ? path.resolve(filePaths[0]) : null;
    if (!picked) return;
    if (picked === filePath) return openRecent(filePath); // back in its place
    let text: string;
    try {
      text = readText(picked);
    } catch {
      host.openDocument(picked); // says why it can't be opened
      return;
    }
    const was = store.knownAt([filePath])[0];
    let same: boolean;
    try {
      same = !was || store.isDocument(was.id, picked, text);
      if (same && was) store.moved(was.id, picked);
    } catch (err) {
      host.cantReadRecords(picked, err);
      return;
    }
    if (same) {
      recent.moved(filePath, picked);
      host.openDocument(picked);
      return;
    }
    const { response } = await host.ask({
      type: "question",
      message: `That isn't ${name} as Corillo knew it.`,
      detail: "It's another file, so it opens as a document of its own, without the comments and history of the one that can't be found.",
      buttons: ["Open It Anyway", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) host.openDocument(picked);
  });

  /**
   * Open a document from the recent list (the start screen, File > Open
   * Recent). One that was moved or deleted since says so, and leaves the Open
   * Recent menu; its start-screen card says it can't be found.
   */
  async function openRecent(filePath: string): Promise<void> {
    if (fs.existsSync(filePath)) {
      host.openDocument(filePath);
      return;
    }
    const now = (await followMoved([filePath])).get(filePath);
    if (now) {
      host.openDocument(now);
      return;
    }
    recent.missing(filePath); // shown again without it (it stays remembered, in case it comes back)
    recentChanged();
    await host.ask({
      type: "info",
      message: `Corillo can't find ${named(filePath)}.`,
      detail: "It may have been moved, renamed or deleted.",
    });
  }

  return { recent, addRecent, replaceRecent, recentChanged, recheckRecent, followMoved, openRecent, clearRecent };
}
