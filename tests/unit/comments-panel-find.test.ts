// Find in the Comments panel's cards, on its own (make-better-3.md row 57, the
// review of Batch 21, S21-24): it was one layer of the panel's class, and is
// now a plain object the panel makes and hands what it needs. Checked here on a
// stand-in panel, without a window.
import { describe, expect, it } from "vitest";
import { EditorState, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { anchorFor } from "../../src/core/anchors";
import type { PassNote, Thread } from "../../src/core/comments";
import { parseMarkdown } from "../../src/core/markdown";
import { changeMarks, changePlugin } from "../../src/renderer/change-marks";
import { commentPlugin, commentRanges, withRanges } from "../../src/renderer/comments";
import { CARD_FOUND, CardFinder, COMMENTS_WANTED, MARGIN, type FindPanel } from "../../src/renderer/comments-panel-find";

const TEXT = "First we plan.\n\nThen we hire three people.\n\nLast we ship.\n";

/** Where the words are in the document. */
function rangeOf(state: EditorState, words: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  state.doc.descendants((node, pos) => {
    if (found || !node.isText) return !found;
    const at = node.text!.indexOf(words);
    if (at >= 0) found = { from: pos + at, to: pos + at + words.length };
    return false;
  });
  if (!found) throw new Error(`no "${words}"`);
  return found;
}

const thread = (id: string, body: string, status: Thread["status"] = "open"): Thread => ({
  id,
  anchor: null,
  to: null,
  status,
  messages: [{ id: `${id}-m`, author: { kind: "person" }, body, created: "2026-01-01" }],
});

/** A stand-in for the panel: a document with comments on words (the rest on the whole document), and a record of what Find asked of it. */
function panelWith(threads: Thread[], notes: PassNote[] = [], placed: Record<string, string> = {}) {
  let state = EditorState.create({ doc: parseMarkdown(TEXT).doc, plugins: [commentPlugin(), changePlugin()] });
  for (const [id, words] of Object.entries(placed)) {
    const range = rangeOf(state, words);
    threads.find((t) => t.id === id)!.anchor = anchorFor(state.doc, range.from, range.to);
    state = state.apply(withRanges(state.tr, { type: "add", id, range, shown: true }));
  }
  const view = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
  } as unknown as EditorView;
  const asked: string[] = [];
  const events: { type: string; detail?: unknown }[] = [];
  class PanelEl extends EventTarget {
    scrollTop = 0;
    visible = true;
    checkVisibility() {
      return this.visible;
    }
  }
  const el = new PanelEl();
  el.addEventListener(CARD_FOUND, (e) => events.push({ type: CARD_FOUND, detail: (e as CustomEvent).detail }));
  el.addEventListener(COMMENTS_WANTED, () => events.push({ type: COMMENTS_WANTED }));
  let showResolved = false;
  const panel: FindPanel = {
    el: el as unknown as HTMLElement,
    host: { view: () => view, settle: () => asked.push("settle"), reveal: (pos) => asked.push(`reveal ${pos}`) },
    threads: () => threads,
    notes: () => notes,
    commentCard: () => undefined,
    noteCard: () => undefined,
    showsResolved: () => showResolved,
    showAnyway: () => asked.push("show anyway"),
    holdCard: (_card, change) => {
      asked.push("hold card");
      change();
    },
    setActive: (id) => {
      asked.push(`active ${id}`);
      view.dispatch(withRanges(view.state.tr, { type: "active", id }));
    },
    render: () => asked.push("render"),
    read: (id) => asked.push(`read ${id}`),
    changeSpans: () => [],
    revealCard: (id) => asked.push(`card ${id}`),
    sight: () => ({ top: 100, bottom: 500, height: 400 }),
    keyboardTo: (id) => asked.push(`keyboard ${id}`),
  };
  return {
    finder: new CardFinder(panel),
    view,
    el,
    asked,
    events,
    showResolved: (on: boolean) => (showResolved = on),
  };
}

describe("Find in the comments' cards", () => {
  it("looks in agents' notes first, newest first, then the comments in the order of their words, resolved ones too", () => {
    const threads = [thread("late", "about shipping"), thread("early", "about planning", "resolved"), thread("whole", "about everything")];
    const notes: PassNote[] = [
      { id: "n1", agent: "Claude", text: "first pass", at: "2026-01-01" },
      { id: "n2", agent: "Claude", text: "second pass", at: "2026-01-02" },
    ];
    const { finder } = panelWith(threads, notes, { late: "we ship", early: "we plan" });
    const found = finder.findable();
    expect(found.map((c) => c.id)).toEqual(["n2", "n1", "whole", "early", "late"]);
    expect(found.find((c) => c.id === "early")).toEqual({ id: "early", resolved: true, parts: [{ key: "early-m", text: "about planning" }] });
    expect(found[0].parts).toEqual([{ key: "note", text: "second pass" }]);
  });

  it("searches again once the comments or notes change", () => {
    const { finder } = panelWith([]);
    const before = finder.searchStamp;
    expect(finder.searchStamp).toBe(before);
    finder.changed();
    expect(finder.searchStamp).not.toBe(before);
  });

  it("brings an open comment it's on into focus, and its words into sight", () => {
    const { finder, view, asked, events } = panelWith([thread("a", "a note on hiring")], [], { a: "three people" });
    finder.showFound("a");
    expect(commentRanges(view.state).active).toBe("a");
    expect(finder.foundResolved).toBeNull();
    expect(asked).toEqual(["settle", "show anyway", "hold card", "active a", "render", "read a", `reveal ${rangeOf(view.state, "three people").from}`, "card a"]);
    expect(events).toEqual([{ type: CARD_FOUND, detail: "a" }]);
  });

  it("shows a hidden resolved comment's card while it's on it, and asks for the panel where it can't be seen", () => {
    const { finder, el, asked, events } = panelWith([thread("r", "done with", "resolved")], [], { r: "we plan" });
    el.visible = false;
    finder.showFound("r");
    expect(finder.foundResolved).toBe("r");
    expect(finder.holdsFound).toBe(true);
    expect(asked.filter((a) => a.startsWith("reveal"))).toEqual([]); // a resolved comment's words aren't brought into sight
    expect(events).toEqual([{ type: COMMENTS_WANTED }, { type: CARD_FOUND, detail: "r" }]);
  });

  it("puts an agent's note in focus the way its change is", () => {
    const { finder, view } = panelWith([], [{ id: "n1", agent: "Claude", text: "a pass", at: "2026-01-01" }]);
    finder.showFound("n1");
    expect(changeMarks(view.state).selected).toBe("n1");
    expect(commentRanges(view.state).active).toBeNull();
  });

  it("closed on a resolved comment's card: the keyboard rests there, and the card goes once it moves on", () => {
    const { finder, asked, showResolved } = panelWith([thread("r", "done with", "resolved")]);
    showResolved(false);
    finder.showFound("r");
    asked.length = 0;
    finder.restOnFound("r");
    expect(asked).toEqual(["keyboard r", "render"]); // not drawn, so nothing has the keyboard on it: it goes
    expect(finder.foundResolved).toBeNull();
    expect(finder.holdsFound).toBe(false);
  });

  it("keeps a resolved comment's card when the resolved ones are shown anyway", () => {
    const { finder, showResolved } = panelWith([thread("r", "done with", "resolved")]);
    showResolved(true);
    finder.showFound("r");
    expect(finder.foundResolved).toBeNull();
  });

  it("scrolls a match in a card into sight, a margin from the panel's edges", () => {
    const { finder, el } = panelWith([]);
    finder.revealFound({ top: 50, bottom: 70, height: 20 } as DOMRect);
    expect(el.scrollTop).toBe(50 - 100 - MARGIN);
    el.scrollTop = 0;
    finder.revealFound({ top: 520, bottom: 540, height: 20 } as DOMRect);
    expect(el.scrollTop).toBe(540 - 500 + MARGIN);
    el.scrollTop = 0;
    finder.revealFound({ top: 200, bottom: 220, height: 20 } as DOMRect);
    expect(el.scrollTop).toBe(0);
  });
});
