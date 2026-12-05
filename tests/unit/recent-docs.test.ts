// The recent documents in the app (src/main/recent-docs.ts), over a throwaway
// folder and without Electron: a document opened goes first on the list and on
// the Mac's own list, the menus wait while Corillo starts, one gone says so
// and leaves the menus, and Find it… joins a document's records only to the
// same document, asking before it opens another file as itself.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The module runs without Electron. (open-tabs.ts, where `within` lives, names it, but uses it only once set up.)
vi.mock("electron", () => ({ app: {}, ipcMain: {} }));

const { setUpRecent } = await import("../../src/main/recent-docs");
const { recentFile } = await import("../../src/main/recent-list");
const { DocumentStore } = await import("../../src/main/store");
type OpenDoc = import("../../src/main/doc-on-disk").OpenDoc;

const root = mkdtempSync(join(tmpdir(), "corillo-recent-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folder = "";
let n = 0;
beforeEach(() => {
  folder = join(root, `case-${++n}`);
  mkdirSync(folder);
});

/** The recent documents with pretend window parts, noting what each was asked. */
function setUp(options: { launching?: boolean; answer?: number; chosen?: string | null } = {}) {
  const asked: string[] = [];
  const opened: string[] = [];
  const macList: string[] = [];
  const told: string[] = [];
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let menus = 0;
  const state = { launching: options.launching ?? false };
  const store = new DocumentStore(join(folder, "data"));
  const docs = new Map<string, OpenDoc>();
  const recentDocs = setUpRecent({
    docs,
    file: recentFile(() => join(folder, "data", "recent.json")),
    store,
    agentsOn: () => [],
    addRecentDocument: (p) => macList.push(p),
    buildMenu: () => menus++,
    page: () => ({ send: (channel: string) => told.push(channel) }),
    launching: () => state.launching,
    handle: (channel, answer) => handlers.set(channel, answer),
    openDocument: (p) => opened.push(p),
    ask: async (o) => {
      asked.push(o.message);
      return { response: options.answer ?? 0 };
    },
    chooseFile: async () => (options.chosen ? { canceled: false, filePaths: [options.chosen] } : { canceled: true, filePaths: [] }),
    cantReadRecords: () => asked.push("records can't be read"),
  });
  const ask = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  return { ...recentDocs, store, asked, opened, macList, told, menus: () => menus, state, ask, channels: [...handlers.keys()] };
}

const file = (name: string, text: string) => {
  const p = join(folder, name);
  writeFileSync(p, text);
  return p;
};

describe("the recent documents", () => {
  it("answer the window's three questions about the list, and Find it…", () => {
    expect(setUp().channels.sort()).toEqual(["app:clear-recent", "app:find-recent", "app:forget-recent", "app:recent-cards"]);
  });

  it("a document opened goes first, on the Mac's list too; the menus are built again, but not while Corillo starts", () => {
    const r = setUp({ launching: true });
    const a = file("a.md", "A\n");
    const b = file("b.md", "B\n");
    r.addRecent(a);
    r.addRecent(b);
    expect(r.recent.all()).toEqual([b, a]);
    if (process.platform === "darwin") expect(r.macList).toEqual([a, b]);
    expect(r.menus()).toBe(0);
    expect(r.told).toEqual(["app:recent-changed", "app:recent-changed"]);
    r.state.launching = false;
    const c = join(folder, "c.md");
    r.replaceRecent(a, c);
    expect(r.recent.all()).toEqual([c, b]);
    expect(r.menus()).toBe(1);
  });

  it("Remove from list takes one off, and a question that isn't a path is ignored", async () => {
    const r = setUp();
    const a = file("a.md", "A\n");
    r.addRecent(a);
    await r.ask("app:forget-recent", 42);
    expect(r.recent.all()).toEqual([a]);
    await r.ask("app:forget-recent", a);
    expect(r.recent.all()).toEqual([]);
  });

  it("opening one that's gone says so plainly, and it leaves File > Open Recent but stays remembered", async () => {
    const r = setUp();
    const a = file("plan.md", "Plan\n");
    r.addRecent(a);
    unlinkSync(a);
    await r.openRecent(a);
    expect(r.opened).toEqual([]);
    expect(r.asked).toEqual(["Corillo can't find plan."]);
    expect(r.recent.entries()).toEqual([]);
    expect(r.recent.all()).toEqual([a]);
  });

  it("opening one that's there opens it", async () => {
    const r = setUp();
    const a = file("plan.md", "Plan\n");
    r.addRecent(a);
    await r.openRecent(a);
    expect(r.opened).toEqual([a]);
    expect(r.asked).toEqual([]);
  });

  it("Find it… with the same document where it is now: its records and its place on the list follow it, and it opens", async () => {
    const a = file("plan.md", "The plan.\n");
    const moved = join(folder, "kept", "plan.md");
    const r = setUp({ chosen: moved });
    const id = r.store.idFor(a, "The plan.\n");
    r.addRecent(a);
    unlinkSync(a);
    mkdirSync(join(folder, "kept"));
    writeFileSync(moved, "The plan.\n"); // a copy put back: another file, with the text Corillo last saved
    await r.ask("app:find-recent", a);
    expect(r.opened).toEqual([moved]);
    expect(r.recent.all()).toEqual([moved]);
    expect(r.store.knownAt([moved])[0]?.id).toBe(id);
    expect(r.asked).toEqual([]);
  });

  it("Find it… with another file: asked first, and Cancel leaves the card and the records as they were", async () => {
    const a = file("plan.md", "The plan.\n");
    const other = file("other.md", "Something else.\n");
    const r = setUp({ chosen: other, answer: 1 });
    r.store.idFor(a, "The plan.\n");
    r.addRecent(a);
    unlinkSync(a);
    await r.ask("app:find-recent", a);
    expect(r.asked).toEqual(["That isn't plan as Corillo knew it."]);
    expect(r.opened).toEqual([]);
    expect(r.recent.all()).toEqual([a]);
  });

  it("Find it… is only for a document on the list", async () => {
    const r = setUp({ chosen: file("x.md", "X\n") });
    await r.ask("app:find-recent", join(folder, "never.md"));
    expect(r.opened).toEqual([]);
    expect(r.asked).toEqual([]);
  });

  it("the start screen's cards: one that can't be found leaves the menus at once", async () => {
    const r = setUp();
    const a = file("a.md", "A\n");
    const b = file("b.md", "B\n");
    r.addRecent(a);
    r.addRecent(b);
    unlinkSync(a);
    const menusBefore = r.menus();
    const cards = (await r.ask("app:recent-cards")) as { path: string; state: string }[];
    expect(cards.map((c) => [c.path, c.state])).toEqual([
      [b, "ok"],
      [a, "missing"],
    ]);
    expect(r.recent.entries().map((e) => e.path)).toEqual([b]);
    expect(r.menus()).toBe(menusBefore + 1);
  });
});
