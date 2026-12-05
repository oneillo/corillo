// The person's comments, as the window asks for them (the review of Batch 21,
// S21-56, moved this out of main.ts): each question names a tab, and its
// answer is the comment service's (comment-service.ts), with any problem said
// in words, never thrown. It runs without Electron: main.ts hands it the
// window's parts.
import type { Anchor } from "../core/anchors";
import type { AnchorUpdate, Author } from "../core/comments";
import { cleanSpans, cleanUndo } from "../core/options";
import { attempt, type ChangeAnchorReport, type CommentService } from "./comment-service";
import type { OpenDoc } from "./doc-on-disk";

export interface CommentChannelsHost {
  docs: Map<string, OpenDoc>;
  /** The open document of a tab; throws if it isn't open. */
  docFor(id: string): OpenDoc;
  comments: CommentService;
  /** Answer one of the window's questions (ipcMain.handle). */
  handle<A extends unknown[]>(channel: string, answer: (event: unknown, ...args: A) => unknown): void;
  /** Hear what the window says, without answering (ipcMain.on). */
  on<A extends unknown[]>(channel: string, listener: (event: unknown, ...args: A) => void): void;
}

/** Given its parts once, as main.ts starts (and by each unit test). */
export function setUpCommentChannels({ docs, docFor, comments, handle, on }: CommentChannelsHost): void {
  // Kept in Corillo's data folder, never in the document. The window acts for the person.

  const person: Author = { kind: "person" };
  const storeOf = (id: string) => docFor(id).storeId;

  // `mention` is the agent the person named with @ (or null): the comment is for it.
  const mentionOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  handle("comments:add", (_e, id: string, body: string, anchor: Anchor | null, mention: unknown) =>
    attempt(() => comments.add(storeOf(id), person, body, anchor, mentionOf(mention), mentionOf(mention))),
  );
  handle("comments:reply", (_e, id: string, threadId: string, body: string, mention: unknown) =>
    attempt(() => comments.reply(storeOf(id), threadId, person, body, mentionOf(mention))),
  );
  handle("comments:edit", (_e, id: string, threadId: string, messageId: string, body: string, mention: unknown) =>
    attempt(() => comments.edit(storeOf(id), threadId, messageId, person, body, mention === undefined ? undefined : mentionOf(mention))),
  );
  handle("comments:delete", (_e, id: string, threadId: string, messageId: string) =>
    attempt(() => comments.remove(storeOf(id), threadId, messageId, person)),
  );
  // Undo straight after a delete (roadmap Batch 9, item 4): only the very message just deleted comes back.
  handle("comments:restore", (_e, id: string, threadId: string, messageId: string) =>
    attempt(() => comments.restore(storeOf(id), String(threadId), String(messageId), person)),
  );
  handle("comments:resolve", (_e, id: string, threadId: string, resolved: boolean) =>
    attempt(() => comments.resolve(storeOf(id), threadId, person, resolved)),
  );
  // The person applied an option on an agent's reply (roadmap Batch 3, item 2).
  handle("comments:choose", (_e, id: string, threadId: string, messageId: string, option: number, spans: unknown, undo: unknown) =>
    attempt(() => comments.choose(storeOf(id), String(threadId), String(messageId), person, Number(option), cleanSpans(spans), cleanUndo(undo))),
  );
  on("comments:anchors", (_e, id: string, anchors: Record<string, AnchorUpdate>) => {
    const doc = docs.get(id);
    try {
      if (doc) comments.setAnchors(doc.storeId, anchors);
    } catch (err) {
      console.error("Couldn't keep where the comments are now.", err); // found again next time
    }
  });
  // Agents' changes for comments (see core/change-links.ts): where the person's edits moved them.
  on("changes:anchors", (_e, id: string, report: ChangeAnchorReport) => {
    const doc = docs.get(id);
    try {
      if (doc && report && typeof report === "object") comments.setChangeAnchors(doc.storeId, report);
    } catch (err) {
      console.error("Couldn't keep where the agents' changes are now.", err);
    }
  });
  // The person marked an agent's note done (roadmap Batch 2, item 3).
  handle("notes:done", (_e, id: string, note: string) => attempt(() => comments.doneNote(storeOf(id), String(note))));
}
