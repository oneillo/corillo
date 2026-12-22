// Batch 31, F31-9: a comment Corillo said it couldn't keep isn't kept anyway.
// comment-service writes first, then keeps the new list in memory, then announces it.
import { afterAll, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Author, Thread } from "../../src/core/comments";
import { attempt, CommentService } from "../../src/main/comment-service";
import { DocumentStore } from "../../src/main/store";

const root = mkdtempSync(join(tmpdir(), "corillo-b31-comments-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

class DiskThatFills extends DocumentStore {
  full = false;
  override writeComments(id: string, threads: Thread[]): void {
    if (this.full) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    super.writeComments(id, threads);
  }
}

it("a comment that couldn't be written isn't kept behind the person's back", () => {
  const store = new DiskThatFills(join(root, "data"));
  const comments = new CommentService(store, () => {});
  const me: Author = { kind: "person" };
  const id = "doc";
  const said = () => comments.threads(id).map((t) => t.messages[0].body);

  comments.add(id, me, "First.", null, null);
  store.full = true;
  // As the window's comments:add does: the person is told it failed.
  expect(attempt(() => comments.add(id, me, "Second, posted while the disk was full.", null, null)).ok).toBe(false);
  expect.soft(said(), "the list agents and later saves work from, after the refusal").toEqual(["First."]);

  store.full = false;
  comments.add(id, me, "Second, posted while the disk was full.", null, null); // the person posts it again
  expect.soft(said(), "after posting it again").toEqual(["First.", "Second, posted while the disk was full."]);
  expect.soft(store.readComments(id).map((t) => t.messages[0].body), "on disk").toEqual(["First.", "Second, posted while the disk was full."]);
});

it("a note that couldn't be written isn't kept or announced", () => {
  const store = new (class extends DocumentStore {
    full = false;
    override writeNotes(id: string, notes: Parameters<DocumentStore["writeNotes"]>[1]): void {
      if (this.full) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      super.writeNotes(id, notes);
    }
  })(join(root, "data-notes"));
  const told: number[] = [];
  const comments = new CommentService(store, () => {}, (_id, notes) => told.push(notes.length));
  const note = (id: string) => ({ id, agent: "Claude", text: "A note.", at: new Date().toISOString() }) as never;
  comments.addNote("doc", note("n1"));
  store.full = true;
  expect(() => comments.addNote("doc", note("n2"))).toThrow();
  expect(comments.notes("doc").map((n) => n.id)).toEqual(["n1"]);
  expect(told).toEqual([1]);
});
