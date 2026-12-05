// The person's comments as the window asks for them (src/main/comment-channels.ts),
// over a throwaway data folder and without Electron: each comes from the
// person, one named with @ is for that agent, a problem comes back in words
// rather than thrown, and what a closed tab says is let go.
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The module runs without Electron: reaching for it fails the import.
vi.mock("electron", () => {
  throw new Error("comment-channels.ts reached for Electron");
});

const { setUpCommentChannels } = await import("../../src/main/comment-channels");
const { CommentService } = await import("../../src/main/comment-service");
const { DocumentStore } = await import("../../src/main/store");
type OpenDoc = import("../../src/main/doc-on-disk").OpenDoc;

const root = mkdtempSync(join(tmpdir(), "corillo-comment-channels-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function setUp() {
  const folder = join(root, `case-${++n}`);
  const file = join(root, `plan-${n}.md`);
  writeFileSync(file, "# Plan\n\nHire two people.\n");
  const store = new DocumentStore(folder);
  const doc: OpenDoc = { id: "tab-1", storeId: store.idFor(file, "# Plan\n\nHire two people.\n"), filePath: file, diskText: "# Plan\n\nHire two people.\n" };
  const docs = new Map([[doc.id, doc]]);
  const comments = new CommentService(store, () => {});
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  setUpCommentChannels({
    docs,
    docFor: (id) => {
      const d = docs.get(id);
      if (!d) throw new Error("That document isn't open.");
      return d;
    },
    comments,
    handle: (channel, answer) => void handlers.set(channel, answer as (...args: unknown[]) => unknown),
    on: (channel, listener) => void handlers.set(channel, listener as (...args: unknown[]) => unknown),
  });
  const ask = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as { ok: boolean; value?: { id: string }; error?: string };
  return { doc, comments, ask, channels: [...handlers.keys()] };
}

describe("the person's comments, from the window", () => {
  it("are the window's ten channels", () => {
    expect(setUp().channels.sort()).toEqual([
      "changes:anchors", "comments:add", "comments:anchors", "comments:choose", "comments:delete", "comments:edit", "comments:reply", "comments:resolve", "comments:restore", "notes:done",
    ]);
  });

  it("a comment is the person's, and one named with @ is for that agent (spaces trimmed); a blank name is for nobody", () => {
    const r = setUp();
    const named = r.ask("comments:add", "tab-1", "Make it three.", null, "  Claude ");
    const plain = r.ask("comments:add", "tab-1", "Looks good.", null, "   ");
    expect(named.ok && plain.ok).toBe(true);
    const threads = r.comments.threads(r.doc.storeId);
    expect(threads.map((t) => [t.messages[0].author, t.to, t.messages[0].body])).toEqual([
      [{ kind: "person" }, "Claude", "Make it three."],
      [{ kind: "person" }, null, "Looks good."],
    ]);
  });

  it("replies, resolves and deletes; a problem comes back in words, never thrown", () => {
    const r = setUp();
    const thread = r.ask("comments:add", "tab-1", "Why two?", null, null).value!.id;
    expect(r.ask("comments:reply", "tab-1", thread, "Budget.", null).ok).toBe(true);
    expect(r.ask("comments:resolve", "tab-1", thread, true).ok).toBe(true);
    expect(r.comments.threads(r.doc.storeId)[0].status).toBe("resolved");
    expect(r.ask("comments:reply", "tab-9", thread, "Elsewhere.", null)).toEqual({ ok: false, error: "That document isn't open." });
  });

  it("where a closed tab's comments moved is let go, without a word", () => {
    const r = setUp();
    // Let go before anything is tried, so nothing goes wrong to log either (the review of Batch 27, B27-5).
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => r.ask("comments:anchors", "tab-9", {})).not.toThrow();
      expect(() => r.ask("changes:anchors", "tab-9", {})).not.toThrow();
      expect(() => r.ask("changes:anchors", "tab-1", null)).not.toThrow();
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});
