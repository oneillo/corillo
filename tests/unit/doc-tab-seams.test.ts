// Where the tab and its Markdown view meet (make-better-3.md row 51, the
// review of Batch 21, S21-34 and S21-36). The editor's document and `source`
// (how the file writes each block of it) always change together, in the tab's
// setDoc, so neither is ever left describing the other's old state; the view
// asks for it there and never sets `source` itself.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(join(import.meta.dirname, "..", "..", "src", "renderer", name), "utf8");

describe("the document and how its file writes it change together", () => {
  it("the tab sets source only in setDoc, and in show before it makes a new state", () => {
    const tab = read("doc-tab.ts");
    const setDoc = /\n  private setDoc\([\s\S]*?\n  \}\n/.exec(tab);
    expect(setDoc).not.toBeNull();
    expect(setDoc![0]).toMatch(/this\.source = source;/);
    const rest = tab.replace(setDoc![0], "");
    const sets = rest.split("\n").filter((line) => /this\.source = /.test(line));
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatch(/this\.source = parsed\.source; \/\/ before the state is made/);
  });

  it("the Markdown view never sets it, and changes the document only through setDoc", () => {
    const view = read("doc-tab-markdown.ts");
    expect(view).not.toMatch(/source = /);
    expect(view).not.toMatch(/this\.tab\.dispatch\(/);
    expect(view).toMatch(/this\.tab\.setDoc\(/);
  });
});
