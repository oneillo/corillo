// Footnotes: numbered in reading order, like Word, whatever their labels are
// in the file. Inserting one adds the marker at the cursor and the note after
// the other notes, and puts the cursor in the note.
//
// In a long document the numbers are kept up to date without re-reading
// everything on each keystroke: each top-level block's markers are
// remembered, and only the blocks an edit touched get their numbers redone,
// unless the edit changed the numbering itself.
//
// Deleting a note's last marker takes the note away too, as in Word (one Undo
// brings both back). A marker cut keeps its note, so pasting it brings it back.
import { NodeSelection, Plugin, PluginKey, TextSelection, type Command, type EditorState, type Transaction } from "prosemirror-state";
import { isHistoryTransaction } from "prosemirror-history";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { Node, Slice } from "prosemirror-model";
import { schema } from "../core/schema";
import { changedRanges } from "./changed-ranges";
import { fromTheText } from "./doc-tab-edits";
import { PICTURE_STAND_IN } from "../core/doc-diff";

const n = schema.nodes;

const isFootnote = (node: Node) => node.type === n.footnote_ref || node.type === n.footnote_def;

interface BlockNotes {
  /** Labels of the markers in the block, in order. */
  refs: string[];
  /** Whether the block holds any marker or note. */
  any: boolean;
}

// What each top-level block holds. A block nobody edited is the same object
// as before, so its entry is reused.
const notesIn = new WeakMap<Node, BlockNotes>();

function blockNotes(block: Node): BlockNotes {
  let found = notesIn.get(block);
  if (!found) {
    const refs: string[] = [];
    let any = isFootnote(block);
    block.descendants((node) => {
      if (node.type === n.footnote_ref) refs.push(node.attrs.label);
      if (isFootnote(node)) any = true;
    });
    found = { refs, any };
    notesIn.set(block, found);
  }
  return found;
}

/** Number each footnote label by where its first marker appears. */
export function footnoteNumbers(doc: Node): Map<string, number> {
  const numbers = new Map<string, number>();
  doc.forEach((block) => {
    for (const label of blockNotes(block).refs) if (!numbers.has(label)) numbers.set(label, numbers.size + 1);
  });
  return numbers;
}

/** The number shown on each marker and note in one top-level block. */
function blockDecorations(block: Node, start: number, numbers: Map<string, number>, out: Decoration[]): void {
  if (!blockNotes(block).any) return;
  const add = (node: Node, pos: number) => {
    const shown = String(numbers.get(node.attrs.label) ?? "?");
    out.push(Decoration.node(pos, pos + node.nodeSize, { "data-number": shown }, { number: shown }));
  };
  if (isFootnote(block)) add(block, start);
  block.descendants((node, pos) => {
    if (isFootnote(node)) add(node, start + 1 + pos);
  });
}

interface NotesState {
  /** The number shown on each marker and note. */
  decorations: DecorationSet;
  /** The labels in numbering order: when this changes, every number is redone. */
  order: string;
}

export const footnoteNumbering = new PluginKey<NotesState>("footnote numbers");

function build(doc: Node): NotesState {
  const numbers = footnoteNumbers(doc);
  const decos: Decoration[] = [];
  doc.forEach((block, offset) => blockDecorations(block, offset, numbers, decos));
  return { decorations: DecorationSet.create(doc, decos), order: [...numbers.keys()].join("\n") };
}

function update(tr: Transaction, old: NotesState): NotesState {
  const doc = tr.doc;
  const numbers = footnoteNumbers(doc);
  const order = [...numbers.keys()].join("\n");
  const ranges = changedRanges(tr);
  if (order !== old.order || !ranges) return build(doc);
  // Same numbering: move the existing numbers along, and redo the blocks the edit touched.
  let decorations = old.decorations.map(tr.mapping, doc);
  doc.forEach((block, start) => {
    const end = start + block.nodeSize;
    if (!ranges.some(([from, to]) => from <= end && to >= start)) return;
    const stale = decorations.find(start, end).filter((d) => d.from >= start && d.to <= end);
    const fresh: Decoration[] = [];
    blockDecorations(block, start, numbers, fresh);
    if (stale.length) decorations = decorations.remove(stale);
    if (fresh.length) decorations = decorations.add(doc, fresh);
  });
  return { decorations, order };
}

function findNote(doc: Node, label: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type === n.footnote_def && node.attrs.label === label) found = pos;
    return !node.isTextblock;
  });
  return found;
}

/** The end of a note's words, where going to the note puts the cursor; null with no note. */
function noteEnd(doc: Node, label: string): number | null {
  const at = findNote(doc, label);
  return at < 0 ? null : at + doc.nodeAt(at)!.nodeSize - 1;
}

/** Just after the number in the text that numbers a note (its first); null with none left. */
function afterNumber(doc: Node, label: string): number | null {
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type === n.footnote_ref && node.attrs.label === label) found = pos + node.nodeSize;
    return true;
  });
  return found;
}

/**
 * Whether a click in a note was on its number, shown in the margin before
 * its first line: left of where its words start, and no lower than that line.
 */
function onNotesNumber(view: EditorView, notePos: number, event: MouseEvent): boolean {
  const start = view.coordsAtPos(notePos + 1, 1);
  return event.clientX < start.left && event.clientY <= start.bottom;
}

/** The footnote number the selection is on: selected, or the cursor just before or after it. */
function numberAtCursor(state: EditorState): Node | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection) return sel.node.type === n.footnote_ref ? sel.node : null;
  if (!sel.empty) return null;
  for (const node of [sel.$from.nodeBefore, sel.$from.nodeAfter]) if (node?.type === n.footnote_ref) return node;
  return null;
}

/**
 * Go to Note, Go Back to Text (F31-19): from a footnote's number in the text
 * to the end of its note, and from anywhere in a note back to just after its
 * number, so the same key goes there and back. Greyed out elsewhere.
 */
export const goBetweenNoteAndNumber: Command = (state, dispatch) => {
  const parent = state.selection.$from.parent;
  const inNote = parent.type === n.footnote_def && state.selection.$to.parent === parent;
  const number = inNote ? null : numberAtCursor(state);
  if (!inNote && !number) return false;
  const label: string = inNote ? parent.attrs.label : number!.attrs.label;
  if (!dispatch) {
    // Kept cheap for the menus: the numbering already knows which notes have a number.
    const order = footnoteNumbering.getState(state)?.order;
    if (inNote && order !== undefined) return order.split("\n").includes(label);
    return (inNote ? afterNumber(state.doc, label) : noteEnd(state.doc, label)) !== null;
  }
  const target = inNote ? afterNumber(state.doc, label) : noteEnd(state.doc, label);
  if (target === null) return false;
  dispatch(state.tr.setSelection(TextSelection.create(state.doc, target)).scrollIntoView());
  return true;
};

/** Whether the cursor is in a note, so the menu item reads Go Back to Text. */
export const inFootnote = (state: EditorState) => state.selection.$from.parent.type === n.footnote_def;

/**
 * Whether these edits are the person deleting in the formatted view: not a
 * cut (the marker may be pasted back), not Undo or Redo (which bring back or
 * take away a marker and its note together, as they were done), and not the
 * Markdown view catching up with what was typed there (the note is still in
 * that text).
 */
const deletesNotes = (tr: Transaction) =>
  tr.getMeta("uiEvent") !== "cut" && !isHistoryTransaction(tr) && !fromTheText(tr);

/**
 * Whether these edits put a marker's Markdown text in where they took the
 * marker out (Code block writes a paragraph's markers as "[^1]"): the
 * marker was rewritten, not deleted, and its note stays.
 */
function rewritten(trs: readonly Transaction[], label: string): boolean {
  const written = `[^${label}]`;
  return trs.some((t) =>
    t.steps.some((step) => {
      const slice = (step as unknown as { slice?: Slice }).slice;
      return !!slice && slice.size >= written.length && slice.content.textBetween(0, slice.size, "\n", PICTURE_STAND_IN).includes(written);
    }),
  );
}

/** Take away the notes whose last marker these edits deleted. */
function dropOrphanNotes(trs: readonly Transaction[], before: EditorState, after: EditorState): Transaction | null {
  const was = footnoteNumbering.getState(before)?.order;
  const is = footnoteNumbering.getState(after)?.order;
  if (!was || was === is || !trs.some((t) => t.docChanged) || !trs.every(deletesNotes)) return null;
  const left = new Set(is ? is.split("\n") : []);
  const notes: [number, number][] = [];
  for (const label of was.split("\n")) {
    if (left.has(label) || rewritten(trs, label)) continue;
    const at = findNote(after.doc, label);
    if (at >= 0) notes.push([at, at + after.doc.nodeAt(at)!.nodeSize]);
  }
  if (!notes.length) return null;
  const tr = after.tr;
  for (const [from, to] of notes.sort((a, b) => b[0] - a[0])) tr.delete(from, to);
  return tr;
}

export function footnotePlugin(): Plugin<NotesState> {
  return new Plugin<NotesState>({
    key: footnoteNumbering,
    state: {
      init: (_c, state) => build(state.doc),
      apply: (tr, old) => (tr.docChanged ? update(tr, old) : old),
    },
    appendTransaction: dropOrphanNotes,
    props: {
      decorations(state) {
        return this.getState(state)?.decorations;
      },
      // Clicking a footnote's number in the text goes to its note; clicking
      // the number in front of a note goes back to it in the text (F31-19).
      handleClickOn(view, _pos, node, nodePos, event, direct) {
        let target: number | null = null;
        if (node.type === n.footnote_ref) target = noteEnd(view.state.doc, node.attrs.label);
        else if (node.type === n.footnote_def && direct && onNotesNumber(view, nodePos, event)) target = afterNumber(view.state.doc, node.attrs.label);
        if (target === null) return false;
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, target)).scrollIntoView());
        return true;
      },
    },
  });
}

/**
 * Insert > Footnote: the number goes at the cursor, or with words selected
 * just after them, and the words stay, as in Word (roadmap Batch 31, F31-3).
 * A selected block (a table, a diagram) has no place in the text for a
 * number, so it's refused there; the menu item greys out.
 */
export const insertFootnote: Command = (state: EditorState, dispatch) => {
  const { $to } = state.selection;
  if (!$to.parent.inlineContent || $to.parent.type.spec.code || $to.parent.type === n.footnote_def) return false;
  if (!$to.parent.canReplaceWith($to.index(), $to.index(), n.footnote_ref)) return false;
  if (!dispatch) return true;
  const used = new Set<string>();
  let lastNoteEnd = -1;
  state.doc.descendants((node, pos) => {
    if (node.type === n.footnote_ref || node.type === n.footnote_def) used.add(node.attrs.label);
    if (node.type === n.footnote_def) lastNoteEnd = pos + node.nodeSize;
    return !node.isTextblock;
  });
  let i = 1;
  while (used.has(String(i))) i++;
  const label = String(i);
  const tr = state.tr.insert($to.pos, n.footnote_ref.create({ label }));
  const notePos = lastNoteEnd >= 0 ? tr.mapping.map(lastNoteEnd) : tr.doc.content.size;
  tr.insert(notePos, n.footnote_def.create({ label }));
  tr.setSelection(TextSelection.create(tr.doc, notePos + 1));
  dispatch(tr.scrollIntoView());
  return true;
};
