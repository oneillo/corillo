// Finding your place in a table written as Markdown text. A big table as text
// is a wall of pipes, so the cell the cursor is in gets a light highlight and
// its row a fainter one, following the cursor. Shown in the formatted view for
// a table kept as Markdown text, and in the Markdown view's text. Only the
// cursor's row is ever marked, so a 500-row table stays quick, and the marks
// never change the text or how it's laid out.
import { Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { tableSpotAt, type TableSpot } from "../core/place";

const ROW = "md-table-row";
const CELL = "md-table-cell";

// The formatted view ----------------------------------------------------------------

// Drawn with the browser's highlights over the page's own words, as Find's
// matches are, not as parts of the page: marks made as parts of the page
// wrapped the row's words again each time the cursor moved to another cell,
// and taking words out of the page ends a run of typing in the find box, so
// each letter was an Undo step of its own whenever Find's match moved in or
// out of a table (roadmap Batch 31, R30-1).

/** What each editor has lit: its row's words and its cell's. Only the editor on screen shows. */
const lit = new Map<EditorView, { row: Range; cell: Range | null }>();

function showLit(): void {
  const rows: Range[] = [];
  const cells: Range[] = [];
  for (const { row, cell } of lit.values()) {
    rows.push(row);
    if (cell) cells.push(cell);
  }
  if (!rows.length) {
    CSS.highlights.delete(ROW);
    CSS.highlights.delete(CELL);
    return;
  }
  // Under Find's highlights, so the match stays plain in a lit cell.
  const row = new Highlight(...rows);
  row.priority = -2;
  const cell = new Highlight(...cells);
  cell.priority = -1;
  CSS.highlights.set(ROW, row);
  CSS.highlights.set(CELL, cell);
}

/** A stretch of the document's words as a range on the page, or null if the page doesn't show it as text. */
function wordsAt(view: EditorView, from: number, to: number): Range | null {
  try {
    const start = view.domAtPos(from, 1);
    const end = view.domAtPos(to, -1);
    const range = new Range();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    return range;
  } catch {
    return null;
  }
}

/** Light the row and cell the cursor is in, if it's in a table kept as Markdown text. */
function light(view: EditorView): void {
  const had = lit.has(view);
  const { $head } = view.state.selection;
  const block = $head.parent;
  const spot = block.type.name === "raw_block" ? tableSpotAt(block.textContent, $head.parentOffset) : null;
  const row = spot && wordsAt(view, $head.start() + spot.lineFrom, $head.start() + spot.lineTo);
  if (!spot || !row) {
    if (had) {
      lit.delete(view);
      showLit();
    }
    return;
  }
  const cell = spot.cellTo > spot.cellFrom ? wordsAt(view, $head.start() + spot.cellFrom, $head.start() + spot.cellTo) : null;
  lit.set(view, { row, cell });
  showLit();
}

/** Highlights the cell and row the cursor is in, in a table kept as Markdown text. */
export function tableTextPlugin(): Plugin {
  return new Plugin({
    view(view) {
      light(view);
      return {
        update(v, previous) {
          // Again after a change (the page may have drawn the words again) or a move of the cursor.
          if (v.state.doc !== previous.doc || !v.state.selection.eq(previous.selection) || lit.has(v)) light(v);
        },
        destroy() {
          if (lit.delete(view)) showLit();
        },
      };
    },
  });
}

// The Markdown view ------------------------------------------------------------------

// A text area can't colour parts of its text, so the marks are drawn on a layer
// behind it holding the same text, set the same way (as Find does). The layer
// holds the text only up to the end of the cursor's row: what comes after
// can't move it. The text above the row is a block of its own, set again only
// when it changes, so typing in a row near the end of a long document doesn't
// lay out everything above it on every key. The layer's parts are made once
// and only their words change: taking anything out of the window ends a run of
// typing in the find box, so each letter was an Undo step of its own whenever
// Find's match moved in or out of a table (roadmap Batch 31, R30-1).
const COPIED = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "tabSize",
  "textIndent", "textTransform", "paddingTop", "paddingLeft", "paddingRight", "whiteSpace", "overflowWrap", "wordBreak",
] as const;

/** Ends the text above the row, so its last line counts even when it's empty. */
const LAST_LINE = String.fromCharCode(0x200b);

export class TextCellHighlight {
  private readonly layer: HTMLElement;
  private readonly text: HTMLElement;
  /** The text above the cursor's row, and the row's words: before the cell, the cell's, after it. */
  private readonly above = new Text("");
  private readonly before = new Text("");
  private readonly inCell = new Text("");
  private readonly after = new Text("");
  /** What `above` holds, or null when it must be set again. */
  private aboveText: string | null = null;
  private frame = 0;
  private shown: { value: string; spot: TableSpot } | null = null;
  private readonly resize = new ResizeObserver(() => {
    this.shown = null;
    this.schedule();
  });

  constructor(private readonly textarea: HTMLTextAreaElement) {
    this.layer = document.createElement("div");
    this.layer.className = "cell-marks";
    this.layer.setAttribute("aria-hidden", "true");
    this.layer.hidden = true;
    this.text = document.createElement("div");
    this.text.className = "cell-marks-text";
    const above = document.createElement("div");
    above.append(this.above);
    const rowLine = document.createElement("div");
    rowLine.style.textIndent = "0"; // the text area's first line only
    const row = document.createElement("span");
    row.className = ROW;
    const cell = document.createElement("span");
    cell.className = CELL;
    cell.append(this.inCell);
    row.append(this.before, cell, this.after);
    rowLine.append(row);
    this.text.append(above, rowLine);
    this.layer.append(this.text);
    textarea.before(this.layer);
    const later = () => this.schedule();
    for (const event of ["selectionchange", "select", "input", "keyup", "mouseup", "focus"]) textarea.addEventListener(event, later);
    textarea.addEventListener("scroll", () => this.follow());
    this.resize.observe(textarea);
  }

  /** Check where the cursor is again, after the text or the cursor changed. */
  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  /** The cell and row being marked, if any (for tests and the status bar). */
  get spot(): TableSpot | null {
    return this.layer.hidden ? null : (this.shown?.spot ?? null);
  }

  update(): void {
    const ta = this.textarea;
    if (!ta.checkVisibility({ visibilityProperty: true })) return this.clear(); // out of sight
    const value = ta.value;
    const head = ta.selectionDirection === "backward" ? ta.selectionStart : ta.selectionEnd;
    const spot = tableSpotAt(value, head);
    if (!spot) return this.clear();
    const same =
      this.shown &&
      this.shown.value === value &&
      this.shown.spot.lineFrom === spot.lineFrom &&
      this.shown.spot.cellFrom === spot.cellFrom &&
      this.shown.spot.cellTo === spot.cellTo;
    const sameRow = !!this.shown && this.shown.spot.lineFrom === spot.lineFrom;
    if (!same) this.draw(value, spot);
    this.shown = { value, spot };
    this.layer.hidden = false;
    this.place(!sameRow);
    ta.classList.add("cell-lit");
    this.follow();
  }

  private draw(value: string, spot: TableSpot): void {
    // The row starts a line, so the text above it ends with a line break: the
    // block above holds the text up to that break, and the row starts below it.
    const above = spot.lineFrom ? value.slice(0, spot.lineFrom - 1) + LAST_LINE : "";
    if (above !== this.aboveText) {
      this.above.data = above;
      this.aboveText = above;
    }
    this.before.data = value.slice(spot.lineFrom, spot.cellFrom);
    this.inCell.data = value.slice(spot.cellFrom, spot.cellTo);
    this.after.data = value.slice(spot.cellTo, spot.lineTo);
  }

  /**
   * Lay the layer over the text area, its text set exactly like the text
   * area's. The type is copied when the row changes (typing in a row keeps it).
   */
  private place(copyType = true): void {
    const ta = this.textarea;
    const parent = this.layer.offsetParent as HTMLElement | null;
    if (!parent) return;
    const box = ta.getBoundingClientRect();
    const around = parent.getBoundingClientRect();
    Object.assign(this.layer.style, {
      left: `${box.left - around.left + parent.scrollLeft}px`,
      top: `${box.top - around.top + parent.scrollTop}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    });
    const style = getComputedStyle(ta);
    if (copyType) for (const name of COPIED) this.text.style[name] = style[name];
    const left = parseFloat(style.paddingLeft);
    const right = parseFloat(style.paddingRight);
    this.text.style.paddingLeft = "0";
    this.text.style.paddingRight = "0";
    this.text.style.marginLeft = `${ta.clientLeft + left}px`;
    this.text.style.marginTop = `${ta.clientTop}px`;
    this.text.style.width = `${ta.clientWidth - left - right}px`;
  }

  private follow(): void {
    if (!this.layer.hidden) this.text.style.transform = `translateY(${-this.textarea.scrollTop}px)`;
  }

  private clear(): void {
    if (this.layer.hidden) return;
    this.layer.hidden = true;
    this.shown = null;
    this.textarea.classList.remove("cell-lit");
  }

  /**
   * Scroll the text area so the cursor is in sight, a third of the way down
   * if it has to move (setting the cursor doesn't scroll a text area).
   */
  revealCursor(): void {
    const ta = this.textarea;
    if (!ta.checkVisibility({ visibilityProperty: true })) return;
    const value = ta.value;
    const at = ta.selectionDirection === "backward" ? ta.selectionStart : ta.selectionEnd;
    // The text up to the cursor, and a mark of no width where it is, in the layer's own parts (see above).
    this.above.data = `${value.slice(0, at)}\u200B`;
    this.aboveText = null;
    this.before.data = this.inCell.data = this.after.data = "";
    const marker = new Range();
    marker.setStart(this.above, at);
    marker.setEnd(this.above, at + 1);
    const wasHidden = this.layer.hidden;
    this.layer.hidden = false;
    this.place();
    this.text.style.transform = "";
    const scale = ta.offsetHeight ? ta.getBoundingClientRect().height / ta.offsetHeight : 1;
    const y = (marker.getBoundingClientRect().top - this.text.getBoundingClientRect().top) / (scale || 1);
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    const top = y + parseFloat(getComputedStyle(ta).paddingTop);
    if (top < ta.scrollTop || top + lineHeight > ta.scrollTop + ta.clientHeight) {
      ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
    }
    this.layer.hidden = wasHidden;
    this.shown = null;
    this.update();
  }

  destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.layer.remove();
  }
}
