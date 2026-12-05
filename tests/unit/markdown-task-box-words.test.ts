// Batch 27, M2 (from Batch 26's review): a task whose own words start with
// "[x]" or "[ ]" was written "- [ ] \[x\] a", with the words' brackets
// escaped, but read back as Markdown text kept as it was, not as a task. So
// it never came back as the page held it, and the safety net couldn't repair
// it either: its careful way writes the same line. Now an escaped box after a
// task's own box is the task's words, as a file's "- \[x\] a" already was.
import { describe, expect, it } from "vitest";
import type { Node } from "prosemirror-model";
import { schema } from "../../src/core/schema";
import { parseMarkdown, serializeMarkdown } from "../../src/core/markdown";
import { checkSave, readsBack } from "../../src/core/write-check";

const task = (words: string, checked: boolean) =>
  schema.node("bullet_list", null, [schema.node("list_item", { checked }, [schema.node("paragraph", null, [schema.text(words)])])]);
const docOf = (block: Node) => schema.node("doc", null, [block]);

describe("a task whose words start with a box", () => {
  for (const [words, checked, line] of [
    ["[x] a", false, "- [ ] \\[x\\] a"],
    ["[ ] a", true, "- [x] \\[ \\] a"],
    ["[X] Call the bank", false, "- [ ] \\[X\\] Call the bank"],
  ] as const) {
    it(`${JSON.stringify(words)} is written ${JSON.stringify(line)} and reads back as the same task`, () => {
      const doc = docOf(task(words, checked));
      const written = serializeMarkdown(doc, parseMarkdown("").source);
      expect(written).toBe(line + "\n");
      const back = parseMarkdown(written).doc;
      expect(back.eq(doc), JSON.stringify(back.toJSON())).toBe(true);
      expect(checkSave(doc, parseMarkdown("").source)).toEqual({ ok: true, text: written, repaired: 0 });
    });
  }

  it("the safety net's careful way reads back too, when the normal writer goes wrong", () => {
    const doc = docOf(task("[x] a", false));
    const net = checkSave(doc, parseMarkdown("").source, "drop-word");
    expect(net.ok && net.repaired).toBe(1);
    if (!net.ok) return;
    expect(parseMarkdown(net.text).doc.eq(doc), net.text).toBe(true);
  });

  it("a file's task with an unescaped box after its own stays the file's text, as before", () => {
    for (const file of ["- [ ] [x] a\n", "- [x] [ ] a\n"]) {
      const { doc } = parseMarkdown(file);
      expect(doc.child(0).type.name, file).toBe("raw_block");
    }
  });

  it("a file's escaped box in a task is the task's words", () => {
    const { doc } = parseMarkdown("- [x] \\[ \\] b\n");
    expect(readsBack(task("[ ] b", true), "- [x] \\[ \\] b")).toBe(true);
    expect(doc.eq(docOf(task("[ ] b", true)))).toBe(true);
  });
});
