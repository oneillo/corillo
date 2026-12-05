// What a save costs the history (A16-5): the save already knows its
// document's id, so the history is given it, and Corillo's list of documents
// is read once a save, not three times.
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const data = vi.hoisted(() => ({ dir: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => data.dir },
  ipcMain: { handle: () => {}, on: () => {} },
}));
data.dir = mkdtempSync(join(tmpdir(), "corillo-history-hooks-"));
afterAll(() => rmSync(data.dir, { recursive: true, force: true }));

const { historyHooks, versionHistory } = await import("../../src/main/history");

describe("a save, in the history", () => {
  it("is recorded under the id the save gives, without looking the document up again", () => {
    const file = join(data.dir, "plan.md");
    writeFileSync(file, "# Plan\n");
    const h = versionHistory();
    const id = h.idFor(file);
    h.seen(id, "# Plan\n");
    // As main.ts's save does just before: the list of documents knows the file as it is now.
    writeFileSync(file, "# Plan\n\nMore.\n");
    h.saved(id, file, "# Plan\n\nMore.\n");
    const lookUp = vi.spyOn(h, "idFor");
    const saved = vi.spyOn(h, "saved");
    historyHooks.saved(id, "# Plan\n\nMore.\n");
    expect(lookUp).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
    expect(h.list(id).map((v) => v.kind)).toEqual(["first", "person"]);
  });
});

describe("an opened document, in the history", () => {
  // Edits brought back to a document whose file is gone open under the id Corillo kept them with (S21-56):
  // looked up by its path, a file that isn't there would start a record of its own.
  it("is looked at under the id it's given, so one whose file is gone still says an agent worked on it", () => {
    const file = join(data.dir, "gone.md");
    writeFileSync(file, "# Gone\n");
    const h = versionHistory();
    const id = h.idFor(file, "# Gone\n");
    h.seen(id, "# Gone\n");
    h.beginPass(id, "Claude");
    writeFileSync(file, "# Gone, edited\n");
    h.saved(id, file, "# Gone, edited\n");
    historyHooks.saved(id, "# Gone, edited\n");
    h.endPass(id);
    unlinkSync(file);
    const lookUp = vi.spyOn(h, "idFor");
    lookUp.mockClear(); // the same spy as the test before's, if it ran
    expect(historyHooks.opened(id, "# Gone, edited\n")).toBe(true);
    expect(lookUp).not.toHaveBeenCalled();
    expect(h.list(id).map((v) => v.kind)).toEqual(["first", "agent"]);
  });
});

describe("edits brought back to a file gone, in the history (B27-3)", () => {
  it("say whether an agent worked on it without adding a version, even when History's latest text isn't theirs", () => {
    const file = join(data.dir, "behind.md");
    writeFileSync(file, "# Behind\n");
    const h = versionHistory();
    const id = h.idFor(file, "# Behind\n");
    h.seen(id, "# Behind\n");
    h.beginPass(id, "Claude");
    writeFileSync(file, "# Behind, edited\n");
    h.saved(id, file, "# Behind, edited\n");
    historyHooks.saved(id, "# Behind, edited\n");
    h.endPass(id);
    unlinkSync(file);
    const before = h.list(id).map((v) => v.kind);
    expect(historyHooks.agentWorked(id)).toBe(true);
    expect(h.list(id).map((v) => v.kind)).toEqual(before);
    expect(historyHooks.agentWorked(h.idFor(join(data.dir, "never.md"), "x"))).toBe(false);
  });
});
