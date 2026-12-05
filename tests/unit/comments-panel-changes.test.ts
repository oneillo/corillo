// Agents' changes for comments, as the Comments panel keeps them
// (src/renderer/comments-panel-changes.ts; make-better-3.md row 57): they were
// part of the panel's class and its parts, and are now a plain object the
// panel makes and hands what it needs. Checked here on a stand-in panel and
// an editor state, without a window.
import { describe, expect, it } from "vitest";
import { EditorState, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { anchorIn, textIndex, type Anchor } from "../../src/core/anchors";
import type { ChangeSpan } from "../../src/core/change-links";
import type { Message, Thread } from "../../src/core/comments";
import { parseMarkdown } from "../../src/core/markdown";
import type { ChangeAnchorReport } from "../../src/preload/preload";
import { changeMarks, changePlugin, present, withChanges } from "../../src/renderer/change-marks";
import { commentPlugin } from "../../src/renderer/comments";
import { AgentChanges, DRIFT, keptChoices, movedALittle, shownChange, type ChangesPanel } from "../../src/renderer/comments-panel-changes";

const TEXT = "We should hire three people this quarter.\n\nThe budget is tight.\n";

/** A span over these words in this Markdown's document, as Corillo stores it. */
function spanIn(markdown: string, words: string, removed: string): ChangeSpan {
  const text = textIndex(parseMarkdown(markdown).doc).text;
  const at = text.indexOf(words);
  if (at < 0) throw new Error(`no "${words}"`);
  return { anchor: anchorIn(text, at, at + words.length), removed };
}

const message = (id: string, extra: Partial<Message> = {}): Message => ({ id, author: { kind: "person" }, body: "a note", created: "2026-01-01", ...extra });

const thread = (id: string, change?: ChangeSpan[], status: Thread["status"] = "open"): Thread => ({
  id,
  anchor: null,
  to: null,
  status,
  messages: [message(`${id}-m`)],
  ...(change ? { change: { round: 1, agent: "Claude", at: "2026-01-02", spans: change } } : {}),
});

/** A stand-in for the panel: a document, its comments, and a record of what the changes asked of it. */
function panelWith(threads: Thread[], markdown = TEXT) {
  let text = markdown;
  let state = EditorState.create({ doc: parseMarkdown(markdown).doc, plugins: [commentPlugin(), changePlugin()] });
  let dispatched = 0;
  const view = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      dispatched++;
      state = state.apply(tr);
    },
    dom: { closest: () => null },
  } as unknown as EditorView;
  const told: ChangeAnchorReport[] = [];
  const revealed: (number | null)[] = [];
  const stand: { threads: Thread[]; panel: ChangesPanel } = {
    threads,
    panel: {
      host: {
        id: "doc",
        api: { saveChangeAnchors: (_id: string, report: ChangeAnchorReport) => told.push(report) } as unknown as ChangesPanel["host"]["api"],
        view: () => view,
        text: () => text,
        reveal: (pos: number | null) => revealed.push(pos),
      },
      threads: () => stand.threads,
      keepThreads: (kept: Thread[]) => (stand.threads = kept),
    },
  };
  return {
    stand,
    changes: new AgentChanges(stand.panel),
    view,
    told,
    revealed,
    dispatched: () => dispatched,
    /** The text replaced, as an agent's change or the Markdown view does. */
    replaceText(markdown: string) {
      text = markdown;
      state = EditorState.create({ doc: parseMarkdown(markdown).doc, plugins: [commentPlugin(), changePlugin()] });
    },
  };
}

/** The words an owner's change is on in the text now. */
const wordsOf = (changes: AgentChanges, view: EditorView, owner: string) => present(changes.spans(owner)).map((s) => view.state.doc.textBetween(s.from, s.to));

describe("the change a comment's card shows", () => {
  const agents = [spanIn(TEXT, "three", "two")];
  const chosen = [spanIn(TEXT, "quarter", "year")];

  it("is the agent's latest round, unless an option the person chose is in the text", () => {
    const t = thread("a", agents);
    expect(shownChange(t, new Map())).toEqual(t.change);
    const standing = new Map([["a", { messageId: "a-m", choice: { option: 0, at: "2026-01-03", undo: [], spans: chosen } }]]);
    expect(shownChange(t, standing)).toEqual({ round: -1, agent: "You", spans: chosen });
  });

  it("is the agent's when the choice lit no text", () => {
    const t = thread("a", agents);
    const standing = new Map([["a", { messageId: "a-m", choice: { option: 0, at: "2026-01-03", undo: [], spans: [] } }]]);
    expect(shownChange(t, standing)).toEqual(t.change);
    expect(shownChange(thread("b"), standing)).toBeUndefined();
  });
});

describe("the choices kept on open comments, in short", () => {
  it("lists each open comment's choices, and leaves out resolved ones", () => {
    const choice = (option: number, at: string) => ({ option, at, undo: [], spans: [] });
    const open = { ...thread("a"), messages: [message("m1", { choices: [choice(0, "t1"), choice(2, "t2")] }), message("m2")] };
    const done = { ...thread("b", undefined, "resolved"), messages: [message("m3", { choices: [choice(1, "t3")] })] };
    expect(keptChoices([open, done])).toBe("a/m1:0@t1,2@t2;");
    expect(keptChoices([done])).toBe("");
  });
});

describe("a change's place moved only a little", () => {
  const at: Anchor = { quote: "three", prefix: "hire ", suffix: " people", offset: 10 };

  it("is the same words in the same surroundings, less than DRIFT away", () => {
    expect(movedALittle(at, { ...at, offset: 10 + DRIFT - 1 })).toBe(true);
    expect(movedALittle(at, { ...at, offset: 10 + DRIFT })).toBe(false);
    expect(movedALittle(at, { ...at, quote: "four" })).toBe(false);
    expect(movedALittle(at, { ...at, prefix: "fire " })).toBe(false);
    expect(movedALittle(at, null)).toBe(false);
  });
});

describe("finding agents' changes in the text", () => {
  it("finds every comment's change after the text was replaced", () => {
    const { changes, view } = panelWith([thread("a", [spanIn(TEXT, "three", "two")]), thread("b", [spanIn(TEXT, "tight", "loose")]), thread("c")]);
    changes.locate(true);
    expect(wordsOf(changes, view, "a")).toEqual(["three"]);
    expect(wordsOf(changes, view, "b")).toEqual(["tight"]);
    expect([...changeMarks(view.state).spans.keys()].sort()).toEqual(["a", "b"]);
  });

  it("otherwise finds only what's new or changed, and lets go of what's gone", () => {
    const { stand, changes, view, dispatched } = panelWith([thread("a", [spanIn(TEXT, "three", "two")])]);
    changes.locate(true);
    const after = dispatched();
    changes.locate(false);
    expect(dispatched()).toBe(after); // nothing changed: nothing sent to the editor
    stand.threads = [thread("a", [spanIn(TEXT, "people", "staff")]), thread("b", [spanIn(TEXT, "budget", "money")])];
    changes.locate(false);
    expect(wordsOf(changes, view, "a")).toEqual(["people"]);
    expect(wordsOf(changes, view, "b")).toEqual(["budget"]);
    stand.threads = [thread("b", [spanIn(TEXT, "budget", "money")])];
    changes.locate(false);
    expect(changeMarks(view.state).spans.has("a")).toBe(false);
    expect(wordsOf(changes, view, "b")).toEqual(["budget"]);
  });
});

describe("telling Corillo where the person's edits moved agents' changes", () => {
  it("tells nothing until the person edits", () => {
    const { changes, told } = panelWith([thread("a", [spanIn(TEXT, "tight", "loose")])]);
    changes.locate(true);
    changes.saveAnchors();
    expect(told).toEqual([]);
  });

  it("after a pause, waits on a change that only moved a little; at once, tells it, and keeps the new place", () => {
    const { stand, changes, view, told } = panelWith([thread("a", [spanIn(TEXT, "tight", "loose")])]);
    changes.locate(true);
    view.dispatch(view.state.tr.insertText("Now ", 1));
    changes.edited(view.state);
    changes.saveAnchors(true);
    expect(told).toEqual([]);
    changes.saveAnchors(false);
    const moved = spanIn(`Now ${TEXT}`, "tight", "loose").anchor;
    expect(told).toEqual([{ threads: { a: { round: 1, anchors: [moved] } } }]);
    expect(stand.threads[0].change!.spans).toEqual([{ anchor: moved, removed: "loose" }]);
    changes.saveAnchors(false);
    expect(told).toHaveLength(1); // told once
  });

  it("drops from the stored list the spans whose words the person deleted, and finds the rest again", () => {
    const { stand, changes, view, told } = panelWith([thread("a", [spanIn(TEXT, "three", "two"), spanIn(TEXT, "tight", "loose")])]);
    changes.locate(true);
    const three = present(changes.spans("a")).find((s) => view.state.doc.textBetween(s.from, s.to) === "three")!;
    view.dispatch(view.state.tr.delete(three.from - 1, three.to)); // " three"
    changes.edited(view.state);
    changes.saveAnchors(false);
    expect(told).toHaveLength(1);
    expect(told[0].threads.a.anchors[0]).toBe(false);
    expect(stand.threads[0].change!.spans.map((s) => s.removed)).toEqual(["loose"]);
    expect(changeMarks(view.state).spans.get("a")!.map((s) => [view.state.doc.textBetween(s.from, s.to), !!s.gone])).toEqual([["tight", false]]);
  });
});

describe("an option the person chose, in the text", () => {
  const BEFORE = "We should hire three people this quarter.\n";
  const AFTER = "We should hire five people this quarter.\n";
  /** An agent's reply offering "five" for "three", with that option chosen. */
  function chosenThread(): Thread {
    const reply = message("r", {
      author: { kind: "agent", name: "Claude" },
      options: [{ label: "Five", edits: [{ find: "three", replace: "five" }] }],
      choices: [{ option: 0, at: "2026-01-03", undo: [{ find: "hire five people", replace: "hire three people" }], spans: [spanIn(AFTER, "five", "three")] }],
    });
    return { ...thread("a", [spanIn(AFTER, "quarter", "year")]), messages: [message("a-m"), reply] };
  }

  it("is what the card lights, while it stands; once Undo takes it out, the agent's change is again", () => {
    const panel = panelWith([chosenThread()], AFTER);
    const { changes } = panel;
    expect(changes.checkChoices()).toBe(true);
    expect(changes.standing("a")?.messageId).toBe("r");
    expect(changes.shown(panel.stand.threads[0])?.round).toBe(-1);
    changes.locate(true);
    expect(wordsOf(changes, panel.view, "a")).toEqual(["five"]);
    expect(changes.checkChoices()).toBe(false); // nothing changed since

    panel.replaceText(BEFORE);
    expect(changes.checkChoices()).toBe(true);
    expect(changes.standing("a")).toBeUndefined();
    expect(changes.shown(panel.stand.threads[0])?.round).toBe(1);
  });

  it("is the place the agent's change waits for, untold, while the choice stands", () => {
    const { changes, view, told } = panelWith([chosenThread()], AFTER);
    changes.checkChoices();
    changes.locate(true);
    view.dispatch(view.state.tr.insertText("Now ", 1));
    changes.edited(view.state);
    changes.saveAnchors(false);
    expect(told).toEqual([]);
  });
});

describe("what the selected change's text said before", () => {
  it("does nothing with no change selected", () => {
    const { changes, view, revealed } = panelWith([thread("a", [spanIn(TEXT, "tight", "loose")])]);
    changes.locate(true);
    changes.toggleBefore();
    expect(changeMarks(view.state).before).toBe(false);
    expect(revealed).toEqual([]);
  });

  it("shows, bringing the old words into sight, and hides", () => {
    const { changes, view, revealed } = panelWith([thread("a", [spanIn(TEXT, "three", "two"), spanIn(TEXT, "tight", "loose")])]);
    changes.locate(true);
    view.dispatch(withChanges(view.state.tr, { type: "select", owner: "a" }));
    changes.toggleBefore();
    expect(changeMarks(view.state).before).toBe(true);
    expect(revealed).toEqual([Math.min(...present(changes.spans("a")).map((s) => s.from))]);
    changes.toggleBefore();
    expect(changeMarks(view.state).before).toBe(false);
    changes.toggleBefore(false);
    expect(changeMarks(view.state).before).toBe(false);
    expect(revealed).toHaveLength(1);
  });

  it("doesn't move the page for a change that only added words", () => {
    const { changes, view, revealed } = panelWith([thread("a", [spanIn(TEXT, "tight", "")])]);
    changes.locate(true);
    view.dispatch(withChanges(view.state.tr, { type: "select", owner: "a" }));
    changes.toggleBefore(true);
    expect(changeMarks(view.state).before).toBe(true);
    expect(revealed).toEqual([]);
  });
});
