// Batch 31, F31-11: a comment's place keeps only its own few words, not the whole text it was cut from.
import { expect, test } from "vitest";
import v8 from "node:v8";
import vm from "node:vm";
import { anchorForQuote } from "../../src/main/agents/finding-words";
import { anchorIn, type Anchor } from "../../src/core/anchors";
import { bigDocument } from "../fixtures/big-document";

v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;
const heapMB = () => {
  collect();
  collect();
  return process.memoryUsage().heapUsed / 1048576;
};

test("the places of 100 comments an agent adds to a long document take a few kilobytes, not a copy of the document each", () => {
  const long = bigDocument();
  const headings = long.split("\n").filter((l) => l.startsWith("### ")).map((l) => l.slice(4));
  const kept: Anchor[] = [];
  const before = heapMB();
  for (let i = 0; i < 100; i++) kept.push(anchorForQuote(long, headings[i]));
  const grew = heapMB() - before;
  expect(kept).toHaveLength(100);
  // 100 places of a quote and 32 characters each side: well under 1 MB.
  expect(grew).toBeLessThan(2);
});

test("a place cut from a text doesn't keep the whole text", () => {
  const kept: Anchor[] = [];
  const before = heapMB();
  for (let i = 0; i < 50; i++) {
    // A fresh text of about 1 MB each time, as each read of a document is.
    const text = Buffer.from(`${i} ${"The quick brown fox jumps over the lazy dog. ".repeat(22_000)}`).toString();
    kept.push(anchorIn(text, 5000, 5040));
  }
  const grew = heapMB() - before;
  expect(kept).toHaveLength(50);
  expect(grew).toBeLessThan(2);
});

test("a place still holds the same words", () => {
  const text = "Before the words. The quoted words here. After the words.";
  const a = anchorIn(text, 18, 39);
  expect(a).toEqual({ quote: "The quoted words here", prefix: "Before the words. ", suffix: ". After the words.", offset: 18 });
});
