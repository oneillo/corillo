// Batch 23's fix agent, on R23-4 (make-better-3, row 64): before 716df6f the
// writer wrote "Mail <1$x$@a> now." with no backslash, and it read back as an
// email link. The safety net caught that in a paragraph and wrote it the
// careful way (every Markdown sign with a backslash), but in a quote or a list
// item it let the text through as it was, since every word came back. Now a
// quote and a list are written the careful way too. Here the writer is made to
// write as it did before 716df6f, for that one text.
import { describe, expect, it, vi } from "vitest";
import type { Node } from "prosemirror-model";

vi.mock("../../src/core/markdown", async (real) => {
  const mod = await real<typeof import("../../src/core/markdown")>();
  // The writer before 716df6f: no backslash before "<" in this address.
  const old = (text: string) => text.replaceAll("\\<1$x$@a>", "<1$x$@a>");
  return {
    ...mod,
    serializeMarkdown: (...args: Parameters<typeof mod.serializeMarkdown>) => old(mod.serializeMarkdown(...args)),
    markdownLayout: (...args: Parameters<typeof mod.markdownLayout>) => {
      const layout = mod.markdownLayout(...args);
      return { ...layout, blocks: layout.blocks.map((b) => b && { ...b, text: old(b.text) }) };
    },
  };
});

const { schema } = await import("../../src/core/schema");
const { parseMarkdown } = await import("../../src/core/markdown");
const { checkSave, meaningOf } = await import("../../src/core/write-check");

const fresh = () => parseMarkdown("").source;
const p = (text: string) => schema.node("paragraph", null, [schema.text(text)]);
const item = (...kids: Node[]) => schema.node("list_item", null, kids);
const LINE = "Mail <1$x$@a> now.";

describe("text the writer turns into an email link, in a quote or a list (row 64)", () => {
  const PLACES: [string, () => Node][] = [
    ["a paragraph", () => p(LINE)],
    ["a heading", () => schema.node("heading", { level: 2 }, [schema.text(LINE)])],
    ["a quote", () => schema.node("blockquote", null, [p(LINE)])],
    ["a quote of two paragraphs and a heading", () => schema.node("blockquote", null, [schema.node("heading", { level: 2 }, [schema.text("Mail")]), p(LINE), p("Thanks.")])],
    ["a list item", () => schema.node("bullet_list", null, [item(p(LINE))])],
    ["a numbered list starting at 3, second item", () => schema.node("ordered_list", { order: 3 }, [item(p("First.")), item(p(LINE), p("More."))])],
    ["a task list", () => schema.node("bullet_list", null, [schema.node("list_item", { checked: true }, [p(LINE)]), schema.node("list_item", { checked: false }, [p("Book the room.")])])],
    ["a list inside a quote, under a sub-list", () => schema.node("blockquote", null, [schema.node("bullet_list", null, [item(p("Top."), schema.node("bullet_list", null, [item(p(LINE))]))])])],
  ];
  for (const [place, block] of PLACES) {
    it(`in ${place}: the net writes it the careful way, and it reads back as text, not a link`, () => {
      const doc = schema.node("doc", null, [block()]);
      const saved = checkSave(doc, fresh());
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(saved.repaired).toBe(1);
      expect(meaningOf(parseMarkdown(saved.text).doc.child(0))).toBe(meaningOf(doc.child(0)));
    });
  }
});

// Batch 26 review, M1: the careful way kept a list's words but not its own
// style: every bullet became "-", "3)" became "3.", a loose list (items a
// blank line apart) came back tight, and a tight list with a sub-list came
// back loose. A list right after another one with another bullet then
// reopened as one list. Now the careful list keeps its bullet, its "." or
// ")", and its spacing.
describe("a list written the careful way keeps its own style (M1)", () => {
  const list = (attrs: Record<string, unknown>, ...items: Node[]) => schema.node("bullet_list", attrs, items);
  const save = (...blocks: Node[]) => {
    const saved = checkSave(schema.node("doc", null, blocks), fresh());
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("not saved");
    expect(saved.repaired).toBe(1);
    return { text: saved.text, doc: parseMarkdown(saved.text).doc };
  };

  it("a list with another bullet right after a list stays a list of its own", () => {
    const { text, doc } = save(list({ bullet: "-" }, item(p("one"))), list({ bullet: "*" }, item(p(LINE))));
    expect(text).toContain("* Mail");
    expect(doc.childCount).toBe(2);
    expect(doc.child(0).childCount).toBe(1);
    expect(doc.child(1).attrs.bullet).toBe("*");
    expect(meaningOf(doc.child(1))).toBe(meaningOf(list({ bullet: "*" }, item(p(LINE)))));
  });

  it('a numbered list written "3)" keeps its ")"', () => {
    const { text, doc } = save(schema.node("ordered_list", { order: 3, delim: ")" }, [item(p(LINE)), item(p("Next."))]));
    expect(text).toMatch(/^3\) Mail/);
    expect(text).toContain("4) Next");
    expect(doc.child(0).attrs.delim).toBe(")");
    expect(doc.child(0).attrs.order).toBe(3);
  });

  it("a loose list (items a blank line apart) stays loose", () => {
    const { doc } = save(list({ tight: false }, item(p("First.")), item(p(LINE))));
    expect(doc.childCount).toBe(1);
    expect(doc.child(0).attrs.tight).toBe(false);
  });

  it("a tight list with a sub-list stays tight, with no blank line before the sub-list", () => {
    const { text, doc } = save(list({ tight: true }, item(p("a"), list({ tight: true }, item(p(LINE)))), item(p("b"))));
    expect(text.trimEnd().split("\n").filter((l) => !l.trim())).toEqual([]);
    expect(doc.child(0).attrs.tight).toBe(true);
    expect(doc.child(0).child(0).child(1).attrs.tight).toBe(true);
  });

  it('a tight list with a sub-list numbered from 3 keeps its words (that sub-list needs the blank line above it)', () => {
    const { doc } = save(list({ tight: true }, item(p("a"), schema.node("ordered_list", { order: 3 }, [item(p(LINE))])), item(p("b"))));
    const want = list({ tight: true }, item(p("a"), schema.node("ordered_list", { order: 3 }, [item(p(LINE))])), item(p("b")));
    expect(meaningOf(doc.child(0))).toBe(meaningOf(want));
  });
});
