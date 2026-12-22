// Insert > Footnote with something selected, and going between a footnote's
// number in the text and its note (roadmap Batch 31, F31-3 and F31-19).
import { describe, expect, it } from "vitest";
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state";
import { parseMarkdown, serializeMarkdown } from "../../src/core/markdown";
import { goBetweenNoteAndNumber, insertFootnote } from "../../src/renderer/footnotes";

/** Where some words start (or end) in the document. */
function place(state: EditorState, words: string, end = false): number {
  let at = -1;
  state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(words)) at = pos + node.text!.indexOf(words) + (end ? words.length : 0);
  });
  if (at < 0) throw new Error(`no "${words}" in the document`);
  return at;
}

function load(text: string) {
  const { doc, source } = parseMarkdown(text);
  return { state: EditorState.create({ doc }), source };
}

function afterFootnoteOn(text: string, from: string, to: string) {
  const { state: start, source } = load(text);
  const state = start.apply(start.tr.setSelection(TextSelection.create(start.doc, place(start, from), place(start, to, true))));
  let next = state;
  expect(insertFootnote(state, (tr) => (next = state.apply(tr)))).toBe(true);
  return { file: serializeMarkdown(next.doc, source), state: next };
}

describe("Insert > Footnote with words selected", () => {
  it("keeps the selected words, with the number after them, and the cursor in the new note", () => {
    const { file, state } = afterFootnoteOn("Sales grew 12 percent last year.\n", "12 percent", "12 percent");
    expect(file).toBe("Sales grew 12 percent[^1] last year.\n\n[^1]: \n");
    expect(state.selection.$from.parent.type.name).toBe("footnote_def");
  });

  it("keeps every paragraph of a selection that runs over several, the number at its end", () => {
    const { file } = afterFootnoteOn("First point made.\n\nSecond point made.\n\nThird point ends.\n", "made.", "Third point");
    expect(file).toBe("First point made.\n\nSecond point made.\n\nThird point[^1] ends.\n\n[^1]: \n");
  });

  it("with no selection, puts the number at the cursor, as before", () => {
    const { state: start, source } = load("Sales grew last year.\n");
    const state = start.apply(start.tr.setSelection(TextSelection.create(start.doc, place(start, "grew", true))));
    let next = state;
    expect(insertFootnote(state, (tr) => (next = state.apply(tr)))).toBe(true);
    expect(serializeMarkdown(next.doc, source)).toBe("Sales grew[^1] last year.\n\n[^1]: \n");
  });

  it("is refused with a whole table selected: a number has no place there", () => {
    const { state: start } = load("Before.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nAfter.\n");
    let table = -1;
    start.doc.forEach((node, offset) => {
      if (node.type.name === "table") table = offset;
    });
    const state = start.apply(start.tr.setSelection(NodeSelection.create(start.doc, table)));
    expect(insertFootnote(state)).toBe(false);
  });
});

describe("going between a footnote's number and its note", () => {
  const TEXT = "Sales grew.[^1] Costs fell.[^2]\n\nMore text.\n\n[^1]: From the report.\n\n[^2]: From the budget.\n";

  const go = (state: EditorState) => {
    let next: EditorState | null = null;
    const done = goBetweenNoteAndNumber(state, (tr) => (next = state.apply(tr)));
    return done ? next! : null;
  };
  const at = (state: EditorState, pos: number) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));

  it("from just after a number, goes to the end of its note", () => {
    const { state } = load(TEXT);
    const there = go(at(state, place(state, "Costs fell.", true) + 1))!;
    expect(there.selection.$from.parent.type.name).toBe("footnote_def");
    expect(there.selection.$from.parent.attrs.label).toBe("2");
    expect(there.selection.$from.parentOffset).toBe("From the budget.".length);
  });

  it("from just before a number, or with the number selected, the same", () => {
    const { state } = load(TEXT);
    const before = place(state, "Sales grew.", true);
    expect(go(at(state, before))!.selection.$from.parent.attrs.label).toBe("1");
    const selected = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, before)));
    expect(go(selected)!.selection.$from.parent.attrs.label).toBe("1");
  });

  it("from anywhere in a note, goes back to just after its number in the text", () => {
    const { state } = load(TEXT);
    const back = go(at(state, place(state, "From the budget") + 3))!;
    expect(back.selection.empty).toBe(true);
    expect(back.selection.$from.parent.type.name).toBe("paragraph");
    expect(back.selection.$from.nodeBefore?.type.name).toBe("footnote_ref");
    expect(back.selection.$from.nodeBefore?.attrs.label).toBe("2");
    // And the same key takes the cursor to the note again.
    expect(go(back)!.selection.$from.parent.attrs.label).toBe("2");
  });

  it("is greyed out away from a number and a note", () => {
    const { state } = load(TEXT);
    expect(goBetweenNoteAndNumber(at(state, place(state, "More") + 2))).toBe(false);
    expect(goBetweenNoteAndNumber(at(state, place(state, "Sales") + 2))).toBe(false);
  });

  it("is greyed out in a note with no number left in the text", () => {
    const { state } = load("Text.\n\n[^9]: A note nobody points to.\n");
    expect(goBetweenNoteAndNumber(at(state, place(state, "A note") + 2))).toBe(false);
  });
});
