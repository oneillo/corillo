// Agents' changes for comments, as the Comments panel keeps them: finding
// each comment's change in the text (see change-marks.ts and
// core/change-links.ts), telling Corillo where the person's edits moved
// them, which of an agent's options chosen are in the text now, and "what it
// said before". A plain object the panel (DocComments, comments-panel.ts)
// makes and hands what it needs.
import type { Node as DocNode } from "prosemirror-model";
import type { EditorState } from "prosemirror-state";
import { textIndex, type Anchor, type TextIndex } from "../core/anchors";
import type { Thread } from "../core/comments";
import type { ChangeSpan } from "../core/change-links";
import { choicesOf, optionsOf, standing, type Choice } from "../core/options";
import { PICTURE_STAND_IN } from "../core/doc-diff";
import type { ChangeAnchorReport } from "../preload/preload";
import { anchorsOf, changeMarks, placeSpans, present, withChanges, type ChangeAction, type MarkedSpan } from "./change-marks";
import { sameAnchor } from "./comments-panel-places";
import type { CommentsHost } from "./comments-panel";

/**
 * How far (in characters) an agent's change's place may drift before Corillo
 * is told, when nothing but its place moved: typing above it moves it without
 * changing its words or the words around them, and the place only breaks ties
 * between repeats of the same words in the same surroundings. A comment's
 * place is told at every pause instead (roadmap Batch 18, W-S2): there the
 * tie decides which copy of repeated words the comment is on if Corillo
 * stops without closing, and a stale place could last the whole session.
 */
export const DRIFT = 300;

/** The same words in the same surroundings, moved by less than DRIFT. */
export const movedALittle = (a: Anchor, b: Anchor | null | undefined) =>
  !!b && a.quote === b.quote && a.prefix === b.prefix && a.suffix === b.suffix && Math.abs(a.offset - b.offset) < DRIFT;

/** One of an agent's options the person chose that's in the text now: the reply it's on, and the choice. */
export interface StandingChoice {
  messageId: string;
  choice: Choice;
}

/** The change a card shows: an agent's round, or (round -1) an option the person chose. */
export interface ShownChange {
  round: number;
  agent: string;
  at?: string;
  spans: ChangeSpan[];
}

/**
 * The change a comment's card lights up: the text an option the person
 * chose changed, while that choice is in the text, else the agent's latest
 * round. A choice's round is -1, so it's never taken for the agent's.
 */
export function shownChange(t: Thread, standingNow: ReadonlyMap<string, StandingChoice>): ShownChange | undefined {
  const chosen = standingNow.get(t.id)?.choice;
  if (chosen?.spans.length) return { round: -1, agent: "You", spans: chosen.spans };
  return t.change;
}

/** The choices kept on open comments, in short, to tell when they change. */
export function keptChoices(threads: readonly Thread[]): string {
  let out = "";
  for (const t of threads) {
    if (t.status !== "open") continue;
    for (const m of t.messages) if (m.choices?.length) out += `${t.id}/${m.id}:${m.choices.map((c) => `${c.option}@${c.at}`).join(",")};`;
  }
  return out;
}

/** What agents' changes use of the panel (DocComments, comments-panel.ts), which makes them. */
export interface ChangesPanel {
  readonly host: Pick<CommentsHost, "api" | "id" | "view" | "text" | "reveal">;
  /** The document's comments as the panel has them. */
  threads(): Thread[];
  /** The comments with their changes' new places, as told to Corillo: the panel keeps these. */
  keepThreads(threads: Thread[]): void;
}

/** Agents' changes for a document's comments, kept for its Comments panel, which makes one for itself and hands it what it needs. */
export class AgentChanges {
  /** What each owner's change was when it was last found in the text, so it's found again only when it changes. */
  private located = new Map<string, string>();
  /** The person's edits moved changes since Corillo was last told where they are. */
  private changesMoved = false;
  /**
   * Each comment with one of an agent's options chosen that's in the text
   * now: its reply and the choice (see `standing` in core/options.ts). Its
   * card says "You chose" and lights the text the choice changed; once Undo
   * takes it out, the agent's own change is lit again (review of Batch 3, B3-R04).
   */
  private standingChoices = new Map<string, StandingChoice>();
  /** What the standing choices were worked out from: the document, and the choices kept on open comments. */
  private choicesSeen: { doc: DocNode | null; kept: string } = { doc: null, kept: "" };

  constructor(private readonly panel: ChangesPanel) {}

  /** The option chosen on this comment that's in the text now, if any. */
  standing(id: string): StandingChoice | undefined {
    return this.standingChoices.get(id);
  }

  /** The change this comment's card lights up (see shownChange). */
  shown(t: Thread): ShownChange | undefined {
    return shownChange(t, this.standingChoices);
  }

  /** Where an owner's change is in the text now (empty if it isn't). */
  spans(owner: string): MarkedSpan[] {
    return changeMarks(this.panel.host.view().state).spans.get(owner) ?? [];
  }

  /** The person edited the text (`state`, after it): any change found in it may have moved. */
  edited(state: EditorState): void {
    if (changeMarks(state).spans.size) this.changesMoved = true;
  }

  /** Each comment with a change, by owner, as stored. */
  private owners(): Map<string, ShownChange> {
    const owners = new Map<string, ShownChange>();
    for (const t of this.panel.threads()) {
      const shown = this.shown(t);
      if (shown?.spans.length) owners.set(t.id, shown);
    }
    return owners;
  }

  /**
   * Work out again which options chosen are in the text, if the document or
   * the choices kept changed since: when the comments come in, and after a
   * pause in typing (Undo, say), never on each keystroke. The text is read
   * only when an open comment has a choice. Whether what's standing changed.
   */
  checkChoices(): boolean {
    const threads = this.panel.threads();
    const kept = keptChoices(threads);
    const doc = this.panel.host.view().state.doc;
    if (kept === this.choicesSeen.kept && (!kept || doc === this.choicesSeen.doc)) return false;
    this.choicesSeen = { doc, kept };
    const next = new Map<string, StandingChoice>();
    if (kept) {
      const text = this.panel.host.text();
      for (const t of threads) {
        if (t.status !== "open") continue;
        for (const m of t.messages) {
          const choices = choicesOf(m);
          const now = choices.length ? standing(text, optionsOf(m), choices) : null;
          if (now) next.set(t.id, { messageId: m.id, choice: now.choice });
        }
      }
    }
    const said = (map: Map<string, StandingChoice>) => [...map].map(([id, c]) => `${id}/${c.messageId}:${c.choice.option}@${c.choice.at}`).join(";");
    const changed = said(next) !== said(this.standingChoices);
    this.standingChoices = next;
    return changed;
  }

  /**
   * Find agents' changes in the text: all of them after the text was replaced,
   * otherwise only those that are new or changed since they were last found.
   */
  locate(all: boolean): void {
    const view = this.panel.host.view();
    if (!view) return;
    const doc = view.state.doc;
    let index: TextIndex | null = null;
    const owners = this.owners();
    const signature = (o: { round: number; spans: ChangeSpan[] }) => `${o.round}:${JSON.stringify(o.spans)}`;
    const actions: ChangeAction[] = [];
    if (all) {
      const spans: Record<string, MarkedSpan[]> = {};
      if (owners.size) index = textIndex(doc);
      for (const [owner, o] of owners) spans[owner] = placeSpans(doc, o.spans, index!);
      this.located = new Map([...owners].map(([owner, o]) => [owner, signature(o)]));
      actions.push({ type: "reset", spans });
    } else {
      for (const [owner, o] of owners) {
        const sig = signature(o);
        if (this.located.get(owner) === sig) continue;
        index ??= textIndex(doc);
        actions.push({ type: "set", owner, spans: placeSpans(doc, o.spans, index) });
        this.located.set(owner, sig);
      }
      for (const owner of [...this.located.keys()]) {
        if (owners.has(owner)) continue;
        actions.push({ type: "remove", owner });
        this.located.delete(owner);
      }
    }
    if (actions.length) view.dispatch(withChanges(view.state.tr, ...actions));
  }

  /**
   * Tell Corillo where the person's edits moved agents' changes, so they're
   * found next time: only the changes that moved, and after a pause in typing
   * (`lazy`) not those that only moved a little.
   */
  saveAnchors(lazy = false): void {
    if (!this.changesMoved) return;
    this.changesMoved = false;
    const host = this.panel.host;
    const view = host.view();
    const marks = changeMarks(view.state);
    const doc = view.state.doc;
    const index = textIndex(doc);
    const report: ChangeAnchorReport = { threads: {} };
    let later = false;
    const moved = (spans: ChangeSpan[], owner: string) => {
      const marked = marks.spans.get(owner);
      if (!marked) return null;
      const anchors = anchorsOf(doc, marked, spans.length, index);
      const same = (close: (a: Anchor, b: Anchor) => boolean) => anchors.every((a, i) => a === null || (a !== false && close(a, spans[i].anchor)));
      if (same(sameAnchor)) return null;
      if (lazy && same(movedALittle)) {
        later = true; // told exactly next time the text is replaced, or the tab closes
        return null;
      }
      // The stored list loses spans whose words the person deleted; the editor's keeps them, marked gone.
      const next: ChangeSpan[] = [];
      spans.forEach((s, i) => {
        const a = anchors[i];
        if (a !== false) next.push(a ? { ...s, anchor: a } : s);
      });
      return { anchors, next };
    };
    this.panel.keepThreads(
      this.panel.threads().map((t) => {
        // A choice in the text is what's marked: the agent's change waits, as it was, for the choice to be taken out.
        if (!t.change?.spans.length || this.standingChoices.get(t.id)?.choice.spans.length) return t;
        const m = moved(t.change.spans, t.id);
        if (!m) return t;
        report.threads[t.id] = { round: t.change.round, anchors: m.anchors };
        const change = { ...t.change, spans: m.next };
        this.located.set(t.id, `${change.round}:${JSON.stringify(change.spans)}`);
        return { ...t, change };
      }),
    );
    if (later) this.changesMoved = true;
    if (Object.keys(report.threads).length) host.api.saveChangeAnchors(host.id, report);
    // Where spans were dropped, the stored list is shorter: find the rest again so their places line up.
    const shrank = [...marks.spans].filter(([, list]) => list.some((s) => s.gone)).map(([owner]) => owner);
    if (shrank.length) {
      for (const owner of shrank) this.located.delete(owner);
      this.locate(false);
    }
  }

  /** Show or hide what the selected change's text said before. */
  toggleBefore(on?: boolean): void {
    const view = this.panel.host.view();
    const marks = changeMarks(view.state);
    if (!marks.selected) return;
    const show = on ?? !marks.before;
    view.dispatch(withChanges(view.state.tr, { type: "before", on: show }));
    if (show) this.revealBefore(marks.selected);
  }

  /**
   * The old words just shown, in sight, unless some already are. They're drawn
   * where the agent changed the text, which can be far from what's on screen:
   * for a comment on the whole document, the page stayed at the top while they
   * showed further down (the owner, 2026-11-11: "When I click on it, I don't see
   * anything happening.").
   */
  private revealBefore(owner: string): void {
    const view = this.panel.host.view();
    const gap = changeMarks(view.state).gaps.get(owner);
    const places = present(this.spans(owner))
      .filter((s) => s.removed.replaceAll(PICTURE_STAND_IN, "").trim() && !(gap && s.point))
      .map((s) => s.from);
    if (gap?.text.replaceAll(PICTURE_STAND_IN, "").trim()) places.push(gap.pos);
    if (!places.length) return;
    const pane = view.dom.closest<HTMLElement>(".canvas");
    if (pane?.checkVisibility()) {
      const seen = pane.getBoundingClientRect();
      const inSight = [...view.dom.querySelectorAll("del.change-before")].some((d) => {
        const r = d.getBoundingClientRect();
        return r.height > 0 && r.bottom > seen.top && r.top < seen.bottom;
      });
      if (inSight) return;
    }
    this.panel.host.reveal(Math.min(...places));
  }
}
