// A new element for the document's tab: its tag, its class, and the attributes it starts with.

export function elWith<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, attrs: Record<string, string> = {}) {
  const e = document.createElement(tag);
  e.className = className;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/**
 * Show `text` in an element that only holds words (a label on the status bar,
 * a button), touching the page only if they changed, and then by changing the
 * words in place. Taking anything out of the page (as setting textContent
 * does, even to the same words) ends the browser's run of typing in whatever
 * box has the keyboard, so a redraw while the person types there would make
 * each letter an Undo step of its own (roadmap Batch 29).
 */
export function setText(e: HTMLElement, text: string): void {
  if (e.textContent === text) return;
  const only = e.childNodes.length === 1 ? e.firstChild : null;
  if (only instanceof Text) only.data = text; // emptied too, the text node kept (roadmap Batch 30, R29-3)
  else e.textContent = text;
}
