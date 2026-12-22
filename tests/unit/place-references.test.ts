// What the person loses: in the Markdown view, a comment made on words that come after a character
// reference (&quot; &lt; &gt; &#39; &copy; ...) lands on other words or on none, and a comment made
// in the Formatted view is marked on the wrong words there. (src/core/place.ts, align.)
// Roadmap Batch 31, F31-5: the Markdown view and the page agree on words after a character reference.
import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../../src/core/markdown";
import { align, docRange, markdownPlace, viewText } from "../../src/core/place";

// Made-up lines. Each holds a character written as a reference, and the same character written plainly further on.
const LINES = [
  { text: 'Tom &quot;Tommy&quot; Jones said "hello" twice\n', words: ["Jones", "said", "twice"] },
  { text: "Fees are &lt; 5% for members and < 9% for guests.\n", words: ["members", "and", "guests"] },
  { text: "It&#39;s the team's plan for the year's end\n", words: ["the", "plan", "end"] },
  // Markdown's own signs between the last match and the reference (the challenger's case).
  { text: '**&quot;Bold&quot;** said "hi" twice\n', words: ["Bold", "said", "twice"] },
  { text: "Salt &amp; pepper & more salt\n", words: ["pepper", "more", "salt"] },
  { text: "A & B &#x26; C and &copy; 2026 &c\n", words: ["B", "C", "and", "2026"] },
];

describe("places after a character reference", () => {
  for (const { text, words } of LINES) {
    it(`words selected in the Markdown text are those words in the document: ${text.trim()}`, () => {
      const { doc, source } = parseMarkdown(text);
      const view = viewText(doc, source);
      for (const word of words) {
        const at = view.text.indexOf(word);
        const range = docRange(doc, view.text, view.spans, at, at + word.length);
        expect(doc.textBetween(range.from, range.to), `"${word}" selected in the Markdown text`).toBe(word);
      }
    });

    it(`a comment's words on the page are marked on those words in the Markdown text: ${text.trim()}`, () => {
      const { doc, source } = parseMarkdown(text);
      const view = viewText(doc, source);
      const shown = doc.child(0).textContent;
      for (const word of words) {
        const pos = 1 + shown.indexOf(word);
        const from = markdownPlace(doc, pos, view.text, view.spans);
        const to = markdownPlace(doc, pos + word.length, view.text, view.spans);
        expect(view.text.slice(from, to), `"${word}" on the page`).toBe(word);
      }
    });
  }
});

describe("align", () => {
  it("matches a character shown from a reference to the reference's last character, so the place after it is after the reference", () => {
    const markdown = 'Tom &quot;T&quot; said "x"';
    const shown = 'Tom "T" said "x"';
    const map = align(shown, markdown);
    expect(markdown[map[4]]).toBe(";");
    expect(markdown.slice(0, map[4] + 1)).toBe("Tom &quot;");
    expect(markdown.slice(0, map[6] + 1)).toBe("Tom &quot;T&quot;");
    expect(markdown.slice(0, map[13] + 1)).toBe('Tom &quot;T&quot; said "');
  });

  it("leaves text with no reference as it was", () => {
    const map = align("a & b", "a & b");
    expect([...map]).toEqual([0, 1, 2, 3, 4]);
  });
});
