// Opening a document's links (src/main/open-links.ts), over a throwaway
// folder and without Electron: only a link saved in the document opens, one
// typed a moment ago is waited for, a web address goes to the browser, a
// document opens in a tab, another kind of file is shown in Finder, and one
// that can't be found says so. Obsidian's notes and pictures alike.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// The module runs without Electron: reaching for it fails the import.
vi.mock("electron", () => {
  throw new Error("open-links.ts reached for Electron");
});

const { setUpLinks } = await import("../../src/main/open-links");
type OpenDoc = import("../../src/main/doc-on-disk").OpenDoc;

const root = mkdtempSync(join(tmpdir(), "corillo-links-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folder = "";
let n = 0;
beforeEach(() => {
  folder = join(root, `case-${++n}`);
  mkdirSync(folder);
  mkdirSync(join(folder, ".obsidian")); // a vault: the search for a note stays in this folder
});
afterEach(() => vi.useRealTimers());

/** One open document with this text, and pretend window parts that note what each was asked. */
function setUp(text: string) {
  const file = join(folder, "plan.md");
  writeFileSync(file, text);
  const doc: OpenDoc = { id: "tab-1", storeId: "doc-1", filePath: file, diskText: text };
  const docs = new Map([[doc.id, doc]]);
  const did: string[] = [];
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  setUpLinks({
    docs,
    notice: (text, _detail, docId) => did.push(`notice on ${docId}: ${text}`),
    openDocument: (p) => did.push(`open ${p}`),
    say: async (message) => did.push(`say ${message}`),
    openExternal: async (url) => void did.push(`browser ${url}`),
    showInFinder: (p) => did.push(`finder ${p}`),
    handle: (channel, answer) => handlers.set(channel, answer),
  });
  const ask = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  return { doc, docs, did, ask };
}

describe("a document's links", () => {
  it("a web address saved in the document opens in the browser, written as browsers expect", async () => {
    const r = setUp("See [the café](https://example.test/Café).\n");
    await r.ask("app:open-link", "https://example.test/Café", "tab-1");
    expect(r.did).toEqual(["browser https://example.test/Caf%C3%A9"]);
  });

  it("one that isn't saved in the document is refused after a moment, with a word on its tab", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const r = setUp("No links here.\n");
    const asked = r.ask("app:open-link", "https://elsewhere.test/", "tab-1");
    await vi.advanceTimersByTimeAsync(3_100);
    await asked;
    expect(r.did).toEqual(["notice on tab-1: Corillo can't open this link."]);
  });

  it("one typed a moment ago opens once that typing is saved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const r = setUp("Nothing yet.\n");
    const asked = r.ask("app:open-link", "https://example.test/new", "tab-1");
    await vi.advanceTimersByTimeAsync(500);
    expect(r.did).toEqual([]);
    r.doc.diskText = "Now [a link](https://example.test/new).\n"; // the tab's save went through
    await vi.advanceTimersByTimeAsync(200);
    await asked;
    expect(r.did).toEqual(["browser https://example.test/new"]);
  });

  it("a heading the window couldn't find says so", async () => {
    const r = setUp("# Plan\n");
    await r.ask("app:open-link", "#Risks%20ahead", "tab-1");
    expect(r.did).toEqual(['say Corillo can\'t find the heading "Risks ahead".']);
  });

  it("a document opens in a tab, another kind of file is shown in Finder, and one that isn't there says so", async () => {
    const r = setUp("[Budget](budget.md), [sheet](numbers.xlsx) and [gone](gone.md).\n");
    writeFileSync(join(folder, "budget.md"), "Budget\n");
    writeFileSync(join(folder, "numbers.xlsx"), "");
    await r.ask("app:open-link", "budget.md", "tab-1");
    await r.ask("app:open-link", "numbers.xlsx", "tab-1");
    await r.ask("app:open-link", "gone.md", "tab-1");
    expect(r.did).toEqual([`open ${join(folder, "budget.md")}`, `finder ${join(folder, "numbers.xlsx")}`, 'say Corillo can\'t find "gone.md".']);
  });

  it("an address of another kind isn't Corillo's to open, and a tab that isn't open is ignored", async () => {
    const r = setUp("[run](vscode://open).\n");
    await r.ask("app:open-link", "vscode://open", "tab-1");
    await r.ask("app:open-link", "https://example.test/", "tab-9");
    expect(r.did).toEqual([]);
  });
});

describe("Obsidian's links", () => {
  it("a note linked in the document opens; one not there says so", async () => {
    const r = setUp("See [[Budget]] and [[Missing]].\n");
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, "notes", "Budget.md"), "Budget\n");
    await r.ask("obsidian:open-note", "tab-1", "Budget");
    await r.ask("obsidian:open-note", "tab-1", "Missing");
    expect(r.did).toEqual([`open ${join(folder, "notes", "Budget.md")}`, 'say Corillo can\'t find the note "Missing".']);
  });

  it("a note link not saved in the document is refused, with a word on its tab", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const r = setUp("No notes.\n");
    writeFileSync(join(folder, "Budget.md"), "Budget\n");
    const asked = r.ask("obsidian:open-note", "tab-1", "Budget");
    await vi.advanceTimersByTimeAsync(3_100);
    await asked;
    expect(r.did).toEqual(["notice on tab-1: Corillo can't open this note link."]);
  });

  it("a picture is found where Obsidian keeps it; a name that isn't a picture's never is", async () => {
    const r = setUp("![[chart.png]]\n");
    mkdirSync(join(folder, "attachments"));
    writeFileSync(join(folder, "attachments", "chart.png"), "");
    writeFileSync(join(folder, "secret.txt"), "");
    expect(await r.ask("obsidian:find-picture", "tab-1", "chart.png")).toBe(pathToFileURL(join(folder, "attachments", "chart.png")).href);
    expect(await r.ask("obsidian:find-picture", "tab-1", "secret.txt")).toBeNull();
  });
});
