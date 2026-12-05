// Find in the comments: what Find looks in on each card, and a card brought into focus and into sight while Find is on a match in it.
import { commentRanges, withRanges } from "./comments";
import { changeMarks, present, withChanges } from "./change-marks";
import { orderThreads } from "./comment-format";
import type { PassNote, Thread } from "../core/comments";
import type { MarkedSpan } from "./change-marks";
import type { CommentsHost } from "./comments-panel";

/** Sent up from the panel when a box in it is to have the keyboard but can't be seen: History gives it its place (history.ts). */
export const COMMENTS_WANTED = "corillo-comments-wanted";
/** Sent from the panel when Find goes into a card, with its id: with Show changes on, History brings its words into sight on the page shown (history.ts). */
export const CARD_FOUND = "corillo-card-found";
/** On the panel: the comment being written, or the one in focus, changed (Show changes' page marks them; roadmap Batch 25, item 1). */
export const COMMENT_MARKS = "corillo-comment-marks";
/** Room kept between what's brought into sight and the panel's edges. */
export const MARGIN = 12;

/** What Find looks in on a card (roadmap Batch 4, item 2): each message, or an agent's note, as the card shows it. */
export interface FindableCard {
  id: string;
  resolved: boolean;
  parts: { key: string; text: string }[];
}

/** What Find in the cards uses of the panel (DocComments, comments-panel.ts), which makes it. */
export interface FindPanel {
  readonly el: HTMLElement;
  readonly host: Pick<CommentsHost, "view" | "settle" | "reveal">;
  threads(): Thread[];
  notes(): PassNote[];
  /** A comment's card, if it has been drawn. */
  commentCard(id: string): HTMLElement | undefined;
  /** An agent's note's card, if it has been drawn. */
  noteCard(id: string): HTMLElement | undefined;
  /** Whether the person shows resolved comments. */
  showsResolved(): boolean;
  /** Shown on this document, even if the person hid the panel. */
  showAnyway(): void;
  /** Keep a card's top where it is on screen through `change` (see DocComments.holdCard). */
  holdCard(card: HTMLElement | undefined, change: () => void): void;
  setActive(id: string | null): void;
  render(): void;
  /** The person read the item's card (see DocComments.read). */
  read(id: string): void;
  /** An agent's change for a note, where it is in the document. */
  changeSpans(owner: string): MarkedSpan[];
  /** Scroll the panel so the card is in sight. */
  revealCard(id: string): void;
  /** Where the cards can be seen, on screen. */
  sight(): { top: number; bottom: number; height: number };
  /** Rest the keyboard on the item's card. */
  keyboardTo(id: string): void;
}

/** Find in the cards of a document's Comments panel, which makes one for itself and hands it what it needs. */
export class CardFinder {
  /** Replaced whenever the comments or notes change, so Find searches them again (roadmap Batch 4, item 2). */
  private findStamp = {};
  /** A resolved comment's card shown while Find is on a match in it, or the keyboard rests on it after (see showFound). */
  private foundResolvedId: string | null = null;
  /** Find is on a match in it now. */
  private foundHeld = false;

  constructor(private readonly panel: FindPanel) {}

  /** Changes whenever what Find looks in does. */
  get searchStamp(): object {
    return this.findStamp;
  }

  /** The comments or notes changed: Find searches them again. */
  changed(): void {
    this.findStamp = {};
  }

  /** A resolved comment's card the panel shows while Find is on it, or the keyboard rests on it after. */
  get foundResolved(): string | null {
    return this.foundResolvedId;
  }

  /** Find is on a match in a resolved comment's card now: it stays, wherever the keyboard goes. */
  get holdsFound(): boolean {
    return this.foundHeld;
  }

  /**
   * What Find looks in, card by card, in the order the panel lists them, with
   * resolved comments where they'd be if they were shown: each message, and
   * an agent's note. Not a comment's quoted words: those are the document's,
   * found there.
   */
  findable(): FindableCard[] {
    const state = this.panel.host.view().state;
    const ranges = commentRanges(state).ranges;
    const gaps = changeMarks(state).gaps;
    const placeOf = (id: string) => ranges.get(id)?.from ?? gaps.get(id)?.pos ?? null;
    const cards = orderThreads(this.panel.threads(), placeOf).map((t) => ({ id: t.id, resolved: t.status === "resolved", parts: t.messages.map((m) => ({ key: m.id, text: m.body })) }));
    const notes = [...this.panel.notes()].reverse().map((n) => ({ id: n.id, resolved: false, parts: [{ key: "note", text: n.text }] }));
    return [...notes, ...cards];
  }

  /** Where a card shows one of the words Find looks in, if the card is drawn. */
  findablePart(id: string, key: string): HTMLElement | null {
    const note = this.panel.noteCard(id);
    const card = this.panel.commentCard(id) ?? note;
    if (!card?.isConnected) return null;
    if (key === "note" && note) return card.querySelector<HTMLElement>(".pass-note-text");
    return card.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(key)}"] > .comment-body`);
  }

  /**
   * Find is on a match in this card: it comes into focus and into sight, as
   * clicking it would, with its words in the document in sight where it has
   * some (never the top, for one on the whole document). A resolved comment's
   * card is shown by itself while Find is on it. The panel shows, and History
   * gives it its place back. The keyboard stays in the find bar.
   */
  showFound(id: string): void {
    const panel = this.panel;
    panel.host.settle();
    const t = panel.threads().find((x) => x.id === id);
    const hidden = t?.status === "resolved" && !panel.showsResolved();
    this.foundResolvedId = hidden ? id : null;
    this.foundHeld = hidden;
    panel.showAnyway();
    const view = panel.host.view();
    panel.holdCard(panel.commentCard(id) ?? panel.noteCard(id), () => {
      if (!t) view.dispatch(withChanges(withRanges(view.state.tr, { type: "active", id: null }), { type: "select", owner: id }));
      else panel.setActive(id);
      panel.render();
    });
    if (!panel.el.checkVisibility()) panel.el.dispatchEvent(new Event(COMMENTS_WANTED, { bubbles: true }));
    panel.read(id);
    const state = view.state;
    const first = t ? null : present(panel.changeSpans(id)).sort((a, b) => a.from - b.from)[0];
    const at = first?.from ?? (t?.status === "open" ? (commentRanges(state).ranges.get(id)?.from ?? changeMarks(state).gaps.get(id)?.pos) : undefined);
    if (at !== undefined) panel.host.reveal(at);
    panel.el.dispatchEvent(new CustomEvent(CARD_FOUND, { detail: id }));
    panel.revealCard(id);
  }

  /** Bring a match Find marks in a card into sight in the panel. */
  revealFound(box: DOMRect): void {
    const seen = this.panel.sight();
    if (!seen.height || !box.height) return;
    if (box.top < seen.top + MARGIN) this.panel.el.scrollTop += box.top - seen.top - MARGIN;
    else if (box.bottom > seen.bottom - MARGIN) this.panel.el.scrollTop += Math.min(box.bottom - seen.bottom + MARGIN, box.top - seen.top - MARGIN);
  }

  /** Find closed on a match in this card: the keyboard rests on it, as Next Comment leaves it (a resolved one's card goes once it moves on). */
  restOnFound(id: string): void {
    this.foundHeld = false;
    this.panel.keyboardTo(id);
    this.letGoFound();
  }

  /** Find moved off a resolved comment's card, or closed: it's hidden again, once the keyboard isn't on it. */
  letGoFound(): void {
    this.foundHeld = false;
    const id = this.foundResolvedId;
    if (!id) return;
    const card = this.panel.commentCard(id);
    if (card?.isConnected && card.contains(document.activeElement)) return;
    this.foundResolvedId = null;
    this.panel.render();
  }
}
