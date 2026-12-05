// Batch 26 review, S1: to find a link definition inside a quote or a list
// ("> [site]: https://..."), the reader looked at each line with a pattern
// that could split a run of "> " signs in every possible way before giving
// up. Each extra quote level took about four times as long: 12 levels of
// "> " before "[a] b" took 0.4 s on one line, and 30 nested quotes holding
// "Mail <1$x$@a> now." ran for minutes (saving reads the quote back too).
// Now each step takes one sign, so a line can be split only one way.
//
// Here: the new pattern says yes and no to the same lines as the old one did
// (tried on short lines only, where the old one is quick), and 30 and 200
// levels of quotes read and save in a blink. Made-up text only.
import { describe, expect, it } from "vitest";
import { NESTED_DEFINITION } from "../../src/core/markdown-read";
import { parseMarkdown } from "../../src/core/markdown";
import { checkSave } from "../../src/core/write-check";

// The pattern as it was before this fix, to compare answers on short lines.
const OLD = /^(?:[ \t>]+|[-+*][ \t]|\d{1,9}[.)][ \t])*\[[^\]]+\]:/;

const LINES = [
  "> [site]: https://example.com",
  "> > [site]: https://example.com",
  ">>[a]: b",
  "> \t> [a]: b",
  "- [^1]: note",
  "* [a]: b",
  "+ [a]: b",
  "*[a]: b",
  "1. [a]: b",
  "12) [a]: b",
  "123456789. [a]: b",
  "1234567890. [a]: b",
  "> - > 3. [x]: y",
  "- - - [a]: b",
  "   [a]: b",
  "[a]: b",
  "> [a] b",
  "> [a]",
  "> []: b",
  "> [a]b: c",
  "> Mail <1$x$@a> now.",
  "> > Mail",
  "Plain words.",
  "",
  "> 1.[a]: b",
  "-[a]: b",
];

describe("finding a link definition inside a quote or a list (S1)", () => {
  for (const line of LINES) {
    it(`gives the same answer as before for ${JSON.stringify(line)}`, () => {
      expect(NESTED_DEFINITION.test(line)).toBe(OLD.test(line));
    });
  }

  it("still finds the definitions it found before", () => {
    for (const line of ["> [site]: x", "> > > [^1]: note", "- [a]: b", "2) > [a]: b"]) expect(NESTED_DEFINITION.test(line)).toBe(true);
    for (const line of ["> [a] b", "> Mail now.", "- one"]) expect(NESTED_DEFINITION.test(line)).toBe(false);
  });

  for (const levels of [30, 200]) {
    it(`looks at a line of ${levels} quote levels in a blink`, () => {
      for (const tail of ["[a] b", "Mail <1$x$@a> now.", "[a]: b"]) {
        const line = "> ".repeat(levels) + tail;
        const t0 = performance.now();
        const found = NESTED_DEFINITION.test(line);
        expect(performance.now() - t0).toBeLessThan(50);
        expect(found).toBe(tail === "[a]: b");
      }
    }, 2000);
  }

  it("opens and saves 30 nested quotes holding an email-like text in well under a second", () => {
    const text = "> ".repeat(30) + "Mail <1$x$@a> now.\n";
    const t0 = performance.now();
    const read = parseMarkdown(text);
    const saved = checkSave(read.doc, read.source);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(saved.ok).toBe(true);
  }, 5000);

  it("still keeps a definition inside 30 nested quotes", () => {
    const text = "> ".repeat(30) + "[site]: https://example.com\n\nSee [site].\n";
    const read = parseMarkdown(text);
    const saved = checkSave(read.doc, read.source);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.text).toContain("[site]: https://example.com");
  }, 5000);
});
