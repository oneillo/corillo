// Batch 31, F31-2 (roadmap D9): a file moved, outside Corillo, onto a path another known
// document already has. The path wins: the document already there keeps its comments and
// history and takes the new text as a change from outside; the moved document counts as
// deleted (its tab says so, and its 30 days start). The same rule where Corillo follows a
// file: an open tab (doc-on-disk.ts), the sweep of closed documents (store.ts), and the
// recent list (recent-docs.ts).
import { afterAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("electron", () => ({ app: {}, ipcMain: {} }));

const disk = await import("../../src/main/doc-on-disk");
const { DocumentStore } = await import("../../src/main/store");
const { setUpRecent } = await import("../../src/main/recent-docs");
const { recentFile } = await import("../../src/main/recent-list");
type OpenDoc = import("../../src/main/doc-on-disk").OpenDoc;

const root = mkdtempSync(join(tmpdir(), "corillo-b31-moved-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const indexOf = (data: string) => JSON.parse(readFileSync(join(data, "documents.json"), "utf8")) as Record<string, { path: string; missing?: unknown }>;

it("a document moved over another open document's file never takes its place in a second tab", async () => {
  const folder = join(root, "docs");
  mkdirSync(folder);
  const store = new DocumentStore(join(root, "data"));
  const sent: [string, ...unknown[]][] = [];
  const docs = new Map<string, OpenDoc>();
  disk.setUpDisk({
    docs,
    send: (channel, ...args) => sent.push([channel, ...args]),
    notice: () => {},
    store: store as never,
    recovery: { clear: () => {} } as never,
    historyHooks: { saved: () => {}, overwriting: () => {}, outside: () => {} },
    replaceRecent: () => {},
    picturesWait: () => {},
  });
  const open = (name: string, text: string): OpenDoc => {
    const filePath = join(folder, name);
    writeFileSync(filePath, text);
    const doc: OpenDoc = { id: `tab-${name}`, storeId: store.idFor(filePath, text), filePath, diskText: text };
    docs.set(doc.id, doc);
    disk.noteIdentity(doc);
    return doc;
  };
  const plan = open("plan.md", "# Plan\n\nThe plan the person has commented on for weeks.\n");
  const draft = open("draft.md", "# Plan\n\nA new draft an agent wrote beside it.\n");
  // The plan has a comment (kept in its records).
  store.writeComments(plan.storeId, [{ id: "c1" } as never]);
  expect(store.idFor(plan.filePath)).toBe(plan.storeId);

  // Another program replaces the plan with the draft.
  renameSync(draft.filePath, plan.filePath);
  disk.recheckOpen(); // coming back to Corillo: the draft isn't where it was, so Corillo looks for it
  for (let i = 0; i < 80 && !draft.missing && draft.filePath !== plan.filePath; i++) await new Promise((r) => setTimeout(r, 100));
  for (const doc of docs.values()) disk.letGo(doc);

  // One file is one tab.
  const places = [...docs.values()].map((d) => d.filePath);
  expect.soft(new Set(places).size, `two tabs on ${plan.filePath}`).toBe(places.length);
  // The plan's comments and history still answer at the plan's path.
  expect.soft(store.idFor(plan.filePath), "the plan's records no longer answer at its path").toBe(plan.storeId);
  expect.soft(store.readComments(store.idFor(plan.filePath)), "the plan's comment").toHaveLength(1);
  // The moved document counts as deleted: its tab says so, and its 30 days start.
  expect.soft(sent.filter(([c, id]) => c === "doc:missing" && id === draft.id), "the draft's tab told it was deleted").toEqual([["doc:missing", draft.id, "deleted"]]);
  expect.soft(sent.filter(([c, id]) => c === "doc:moved" && id === draft.id), "the draft's tab told it moved").toEqual([]);
  expect.soft(indexOf(join(root, "data"))[draft.storeId]?.missing, "the draft's 30 days").toBeTruthy();
  expect.soft(indexOf(join(root, "data"))[draft.storeId]?.path, "the draft's record keeps its old name").toBe(draft.filePath);
}, 20_000);

it("the sweep never leaves two records answering to one path", async () => {
  const store = new DocumentStore(join(root, "sweep", "data"));
  mkdirSync(join(root, "sweep", "documents"), { recursive: true });
  mkdirSync(join(root, "sweep", "desktop"));
  const plan = join(root, "sweep", "documents", "plan.md");
  const draft = join(root, "sweep", "desktop", "plan.md");
  writeFileSync(plan, "# Plan\n\nThe plan, with weeks of comments.\n");
  writeFileSync(draft, "# Plan\n\nA newer draft.\n");
  const planId = store.idFor(plan, readFileSync(plan, "utf8")); // known first: the older record
  const draftId = store.idFor(draft, readFileSync(draft, "utf8"));
  store.writeComments(planId, [{ id: "on-the-plan" } as never]);
  store.writeComments(draftId, [{ id: "on-the-draft" } as never]);

  renameSync(draft, plan); // the draft replaces the plan, both closed
  await store.sweep(new Set());

  const index = JSON.parse(readFileSync(join(root, "sweep", "data", "documents.json"), "utf8")) as Record<string, { path: string }>;
  const there = Object.entries(index).filter(([, e]) => e.path === plan).map(([id]) => (id === planId ? "the plan's record" : id === draftId ? "the draft's record" : id));
  expect(there, "records answering to documents/plan.md").toHaveLength(1);
  expect(there).toEqual(["the plan's record"]);
  expect(store.readComments(store.idFor(plan)).map((t) => t.id), "the comments at plan.md").toEqual(["on-the-plan"]);
}, 20_000);

it("the recent list doesn't follow a closed document onto a path another known document has", async () => {
  const folder = join(root, "recent");
  mkdirSync(join(folder, "documents"), { recursive: true });
  mkdirSync(join(folder, "desktop"));
  const store = new DocumentStore(join(folder, "data"));
  const plan = join(folder, "documents", "plan.md");
  const draft = join(folder, "desktop", "plan.md");
  writeFileSync(plan, "# Plan\n\nThe plan, with weeks of comments.\n");
  writeFileSync(draft, "# Plan\n\nA newer draft.\n");
  const planId = store.idFor(plan, readFileSync(plan, "utf8"));
  const draftId = store.idFor(draft, readFileSync(draft, "utf8"));
  const recentDocs = setUpRecent({
    docs: new Map<string, OpenDoc>(),
    file: recentFile(() => join(folder, "data", "recent.json")),
    store,
    agentsOn: () => [],
    addRecentDocument: () => {},
    buildMenu: () => {},
    page: () => null,
    launching: () => false,
    handle: () => {},
    openDocument: () => {},
    ask: async () => ({ response: 0 }),
    chooseFile: async () => ({ canceled: true, filePaths: [] }),
    cantReadRecords: () => {},
  });
  recentDocs.addRecent(plan);
  recentDocs.addRecent(draft);

  renameSync(draft, plan);
  const found = await recentDocs.followMoved([draft]);

  expect(found.size, "followed onto the plan's path").toBe(0);
  expect(store.idFor(plan)).toBe(planId);
  const index = indexOf(join(folder, "data"));
  expect(Object.entries(index).filter(([, e]) => e.path === plan).map(([id]) => id)).toEqual([planId]);
  expect(index[draftId].path).toBe(draft);
}, 20_000);

// Review of Batch 31, R31-1: a document whose own file went (to the Trash, deleted, moved away)
// no longer holds its path. A plain rename onto that name is followed, as before F31-2: the
// renamed document keeps its comments and history there, and the gone one's don't show.
const diskWith = (store: InstanceType<typeof DocumentStore>, docs: Map<string, OpenDoc>, sent: [string, ...unknown[]][]) =>
  disk.setUpDisk({
    docs,
    send: (channel, ...args) => sent.push([channel, ...args]),
    notice: () => {},
    store: store as never,
    recovery: { clear: () => {} } as never,
    historyHooks: { saved: () => {}, overwriting: () => {}, outside: () => {} },
    replaceRecent: () => {},
    picturesWait: () => {},
  });
const settle = async (done: () => boolean) => {
  for (let i = 0; i < 80 && !done(); i++) await new Promise((r) => setTimeout(r, 100));
};

it("trash plan.md, then rename draft.md to plan.md: the draft keeps its comments and history there (R31-1)", async () => {
  const folder = join(root, "trashed-closed");
  const trash = join(root, "trashed-closed-bin");
  mkdirSync(folder);
  mkdirSync(trash);
  const store = new DocumentStore(join(root, "trashed-closed-data"));
  const sent: [string, ...unknown[]][] = [];
  const docs = new Map<string, OpenDoc>();
  diskWith(store, docs, sent);
  const plan = join(folder, "plan.md");
  writeFileSync(plan, "# Plan\n\nThe old plan.\n");
  const planId = store.idFor(plan, readFileSync(plan, "utf8")); // known, closed
  store.writeComments(planId, [{ id: "on-the-plan" } as never]);
  const draftPath = join(folder, "draft.md");
  writeFileSync(draftPath, "# Plan\n\nThe new draft.\n");
  const draft: OpenDoc = { id: "tab-draft", storeId: store.idFor(draftPath, "# Plan\n\nThe new draft.\n"), filePath: draftPath, diskText: "# Plan\n\nThe new draft.\n" };
  docs.set(draft.id, draft);
  disk.noteIdentity(draft);
  store.writeComments(draft.storeId, [{ id: "on-the-draft" } as never]);

  renameSync(plan, join(trash, "plan.md")); // to the Trash, not yet noticed by Corillo
  renameSync(draftPath, plan); // then a plain rename in Finder
  disk.recheckOpen();
  await settle(() => !!draft.missing || draft.filePath === plan);
  disk.letGo(draft);

  expect.soft(draft.filePath, "the draft's tab followed it").toBe(plan);
  expect.soft(sent.filter(([c]) => c === "doc:missing"), "told it was deleted").toEqual([]);
  expect.soft(store.otherAt(plan, draft.storeId), "the trashed plan still holds plan.md").toBe(false);
  expect.soft(store.idFor(plan), "the records at plan.md").toBe(draft.storeId);
  expect.soft(store.readComments(store.idFor(plan)).map((t) => t.id), "the comments at plan.md").toEqual(["on-the-draft"]);
}, 20_000);

it("an open plan.md deleted outright, then draft.md renamed onto it: the draft follows (R31-1)", async () => {
  const folder = join(root, "deleted-open");
  mkdirSync(folder);
  const store = new DocumentStore(join(root, "deleted-open-data"));
  const sent: [string, ...unknown[]][] = [];
  const docs = new Map<string, OpenDoc>();
  diskWith(store, docs, sent);
  const open = (name: string, text: string): OpenDoc => {
    const filePath = join(folder, name);
    writeFileSync(filePath, text);
    const doc: OpenDoc = { id: `tab-${name}`, storeId: store.idFor(filePath, text), filePath, diskText: text };
    docs.set(doc.id, doc);
    disk.noteIdentity(doc);
    disk.watchFile(doc);
    return doc;
  };
  const plan = open("plan.md", "# Plan\n\nThe old plan.\n");
  const draft = open("draft.md", "# Plan\n\nThe new draft.\n");
  store.writeComments(plan.storeId, [{ id: "on-the-plan" } as never]);
  store.writeComments(draft.storeId, [{ id: "on-the-draft" } as never]);

  rmSync(plan.filePath); // deleted outright while open
  disk.recheckOpen();
  await settle(() => !!plan.missing);
  expect(plan.missing, "the plan's tab says deleted").toBe(true);
  const planPath = plan.filePath;
  renameSync(draft.filePath, planPath);
  disk.recheckOpen();
  await settle(() => !!draft.missing || draft.filePath === planPath);
  await new Promise((r) => setTimeout(r, 400)); // the plan's watcher has had its say
  for (const doc of docs.values()) disk.letGo(doc);

  expect.soft(draft.filePath, "the draft's tab followed it").toBe(planPath);
  expect.soft(sent.filter(([c, id]) => c === "doc:missing" && id === draft.id), "the draft told it was deleted").toEqual([]);
  expect.soft(plan.missing, "the deleted plan's tab took the draft's file").toBe(true);
  expect.soft(sent.filter(([c, id]) => (c === "doc:found" || c === "doc:changed-on-disk") && id === plan.id), "the plan's tab told").toEqual([]);
  expect.soft(store.idFor(planPath), "the records at plan.md").toBe(draft.storeId);
  expect.soft(store.readComments(store.idFor(planPath)).map((t) => t.id), "the comments at plan.md").toEqual(["on-the-draft"]);
}, 20_000);

it("the sweep follows a closed draft renamed onto a trashed plan's name, and only its records answer there (R31-1)", async () => {
  const folder = join(root, "sweep-trashed");
  const trash = join(root, "sweep-trashed-bin");
  mkdirSync(folder);
  mkdirSync(trash);
  const store = new DocumentStore(join(root, "sweep-trashed-data"));
  const plan = join(folder, "plan.md");
  const draft = join(folder, "draft.md");
  writeFileSync(plan, "# Plan\n\nThe old plan.\n");
  writeFileSync(draft, "# Plan\n\nThe new draft.\n");
  const planId = store.idFor(plan, readFileSync(plan, "utf8"));
  const draftId = store.idFor(draft, readFileSync(draft, "utf8"));
  store.writeComments(planId, [{ id: "on-the-plan" } as never]);
  store.writeComments(draftId, [{ id: "on-the-draft" } as never]);

  renameSync(plan, join(trash, "plan.md"));
  renameSync(draft, plan);
  await store.sweep(new Set());

  const index = indexOf(join(root, "sweep-trashed-data"));
  expect.soft(Object.entries(index).filter(([, e]) => e.path === plan).map(([id]) => (id === draftId ? "the draft's record" : id === planId ? "the plan's record" : id))).toEqual(["the draft's record"]);
  expect.soft(store.readComments(store.idFor(plan)).map((t) => t.id), "the comments at plan.md").toEqual(["on-the-draft"]);
}, 20_000);
