// Where the line with the cursor is in a text box, on screen: measured on a copy of its text out of sight (a comment box, kept in sight as it grows; see comments-panel.ts).
/** Copied from a comment box, to find the line its cursor is on. */
const COPIED = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "tabSize",
  "textTransform", "whiteSpace", "overflowWrap", "wordBreak",
] as const;

/**
 * The copy, made once and then kept in the page, out of sight. Taking anything
 * out of the page ends the browser's run of typing in the box with the
 * keyboard (each letter would then be an Undo step of its own; roadmap
 * Batch 30, R29-1), so the copy's words are changed in place, never put in
 * and taken out.
 */
let copy: { el: HTMLDivElement; words: Text; marker: HTMLSpanElement } | null = null;

function theCopy(): NonNullable<typeof copy> {
  if (!copy) {
    const el = document.createElement("div");
    el.setAttribute("aria-hidden", "true");
    const words = new Text("");
    const marker = document.createElement("span");
    marker.textContent = "\u200B";
    el.append(words, marker);
    copy = { el, words, marker };
  }
  if (!copy.el.isConnected) document.body.append(copy.el);
  return copy;
}

/** Where the line with the cursor is in a comment box, on screen. */
export function caretLine(box: HTMLTextAreaElement): { top: number; bottom: number } {
  const style = getComputedStyle(box);
  const { el, words, marker } = theCopy();
  for (const name of COPIED) el.style[name] = style[name];
  const left = parseFloat(style.paddingLeft) || 0;
  const right = parseFloat(style.paddingRight) || 0;
  Object.assign(el.style, {
    position: "absolute",
    top: "0",
    left: "-10000px",
    visibility: "hidden",
    boxSizing: "content-box",
    padding: "0",
    width: `${Math.max(0, box.clientWidth - left - right)}px`,
  });
  const head = box.selectionDirection === "backward" ? box.selectionStart : box.selectionEnd;
  words.data = box.value.slice(0, head);
  const offset = marker.offsetTop;
  words.data = ""; // the comment's words aren't kept in the copy
  const rect = box.getBoundingClientRect();
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 13) * 1.4;
  const top = rect.top + box.clientTop + (parseFloat(style.paddingTop) || 0) + offset - box.scrollTop;
  return { top, bottom: top + lineHeight };
}
