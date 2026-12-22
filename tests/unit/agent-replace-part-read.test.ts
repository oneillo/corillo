// Batch 31, F31-1: an agent given only part of a long document can't replace all of it.
// A document over 40,000 characters is given as its outline and its first lines. Until the
// agent has read every other line by from_line and to_line, replace_document with text is
// refused; and a replace's answer says how many lines went, not only what's new.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentService, type AgentDoc, type AgentHost } from "../../src/main/agents/agent-service";
import { linesChanged } from "../../src/main/agents/follow-edits";
import { noHooks, type AgentHooks } from "../../src/main/agents/shapes";
import type { Version } from "../../src/core/versions";
import { spliceRefused } from "../../src/main/agents/limits-and-words";
import { CommentService } from "../../src/main/comment-service";
import { DocumentStore } from "../../src/main/store";

const LONG_DASH = String.fromCharCode(8212);
const root = mkdtempSync(join(tmpdir(), "corillo-b31-long-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const REPORT = "/docs/report.md";
// Sixty sections, about 80,000 characters: twice what one read gives whole.
const section = (n: number) => `## Section ${n}\n\n${`Sentence ${n} of the report, which the person wrote and wants kept. `.repeat(18)}\n\n`;
const REPORT_TEXT = `# Report\n\n${Array.from({ length: 60 }, (_, i) => section(i + 1)).join("")}`;

let made = 0;
function setUp(text = REPORT_TEXT) {
  const file = { text };
  const doc: AgentDoc = { id: "tab-1", storeId: "report", filePath: REPORT };
  const host: AgentHost = {
    find: (p) => (p === REPORT ? doc : null),
    open: () => doc,
    openDocs: () => [doc],
    byStoreId: (id) => (id === doc.storeId ? doc : null),
    read: () => file.text,
    write: (_doc, text) => {
      file.text = text;
    },
    create: () => {},
    flush: async () => "saved",
    announce: () => {},
    backToYou: () => {},
    kindOf: (p) => (p === REPORT ? "file" : null),
    picturesWait: () => {},
    exportDocument: async () => ({ outputPath: "", notes: [] }),
  };
  // Version 1 is the report as it first was.
  const first = { n: 1, kind: "first", created: "2026-12-01T09:00:00.000Z", saved: "2026-12-01T09:00:00.000Z" } as Version;
  const hooks: AgentHooks = { ...noHooks, versions: () => [first], versionText: (_id, n) => (n === 1 ? REPORT_TEXT : null) };
  const service = new AgentService(host, new CommentService(new DocumentStore(join(root, `data-${made++}`)), () => {}), hooks, { waitMs: 0 });
  const { sessionId } = service.connect({ name: "claude-code" });
  const call = (tool: string, args: Record<string, unknown>) => service.call(sessionId, tool, args);
  /** Reads every line from `from` on by from_line, as an agent reading the rest does. */
  const readAllByLines = async (from = 1) => {
    for (;;) {
      const r = await call("read_document", { path: REPORT, from_line: from });
      expect(r.isError, r.text.slice(0, 200)).toBe(false);
      const next = /read on from line (\d+)/.exec(r.text);
      if (!next) return;
      from = Number(next[1]);
    }
  };
  return { file, call, readAllByLines };
}

describe("replace_document after only part of a long document was given", () => {
  it("is refused, in plain words that say what to do, and the document is left as it was", async () => {
    const { file, call } = setUp();
    const taken = await call("take_document", { path: REPORT });
    expect(taken.isError, taken.text.slice(0, 200)).toBe(false);
    const shown = Number(/its first (\d+) lines/.exec(taken.text)?.[1]);
    expect(shown).toBeGreaterThan(0);
    const start = `${REPORT_TEXT.split("\n").slice(0, shown).join("\n")}\n`;
    expect(start.length).toBeLessThan(REPORT_TEXT.length / 2);

    const replaced = await call("replace_document", { path: REPORT, text: start.replace("# Report", "# Final report") });
    expect(replaced.isError, replaced.text.slice(0, 200)).toBe(true);
    expect(replaced.text).toContain("Nothing was changed");
    expect(replaced.text).toContain("only part of report.md");
    expect(replaced.text).toContain("edit_document");
    expect(replaced.text).toContain("from_line and to_line");
    // It names the lines still to read, from just after the start.
    expect(replaced.text).toContain(`line ${shown + 1}`);
    expect(replaced.text).not.toContain(LONG_DASH);
    expect(file.text).toBe(REPORT_TEXT);
    // An edit still goes through.
    const edited = await call("edit_document", { path: REPORT, edits: [{ find: "# Report", replace: "# Final report" }] });
    expect(edited.isError, edited.text.slice(0, 200)).toBe(false);
    expect(file.text).toBe(REPORT_TEXT.replace("# Report", "# Final report"));
  });

  it("is refused still after later reads that give only what changed", async () => {
    const { file, call } = setUp();
    await call("take_document", { path: REPORT });
    // Another app changes a line; the agent's next read gives only that change.
    file.text = file.text.replace("Sentence 3 of", "Sentence three of");
    const read = await call("read_document", { path: REPORT });
    expect(read.text).toContain("Changes to report.md since your last read");
    const replaced = await call("replace_document", { path: REPORT, text: "# Report\n\nShort now.\n" });
    expect(replaced.isError).toBe(true);
    expect(replaced.text).toContain("only part of report.md");
    expect(file.text).toContain("Sentence three of");
  });

  it("goes through once every line has been read by lines, and says how many lines went", async () => {
    const { file, call, readAllByLines } = setUp();
    const taken = await call("take_document", { path: REPORT });
    const shown = Number(/its first (\d+) lines/.exec(taken.text)?.[1]);
    // Reading only part of the rest isn't enough.
    await call("read_document", { path: REPORT, from_line: shown + 1, to_line: shown + 10 });
    expect((await call("replace_document", { path: REPORT, text: "# Report\n\nShort now.\n" })).isError).toBe(true);
    // The rest, read by lines, is.
    await readAllByLines(shown + 11);
    const lines = REPORT_TEXT.split("\n").length;
    const replaced = await call("replace_document", { path: REPORT, text: "# Final report\n\nShort now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(false);
    expect(file.text).toBe("# Final report\n\nShort now.\n");
    expect(replaced.text).toMatch(/\(\d+ of 4 lines new or changed, \d+ removed\)/);
    const removed = Number(/, (\d+) removed\)/.exec(replaced.text)?.[1]);
    expect(removed).toBeGreaterThan(lines - 10);
  });

  it("goes through when the whole document was read by lines from the start", async () => {
    const { call, readAllByLines } = setUp();
    await call("take_document", { path: REPORT });
    await readAllByLines(1);
    const replaced = await call("replace_document", { path: REPORT, text: REPORT_TEXT.replace("# Report", "# Final report") });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(false);
    expect(replaced.text).toContain("(1 of");
    // Its own text is now the whole of it: a second replace needs no reading.
    const again = await call("replace_document", { path: REPORT, text: REPORT_TEXT });
    expect(again.isError, again.text.slice(0, 300)).toBe(false);
  });

  it("is refused again after a later read gives only the outline and start once more", async () => {
    const { file, call, readAllByLines } = setUp();
    await call("take_document", { path: REPORT });
    await readAllByLines(1);
    // Another app rewrites much of it: too much to send as changes, so the next read is the outline again.
    file.text = REPORT_TEXT.replaceAll("the person wrote", "someone else wrote");
    const read = await call("read_document", { path: REPORT });
    expect(read.text).toContain("this is its outline");
    expect((await call("replace_document", { path: REPORT, text: "# Short\n" })).isError).toBe(true);
  });

  it("from_version isn't refused for it: the agent doesn't send the text", async () => {
    const { call } = setUp();
    await call("take_document", { path: REPORT });
    const back = await call("replace_document", { path: REPORT, from_version: 1 });
    expect(back.text).not.toContain("only part of");
  });
});

describe("what a replace says it changed", () => {
  it("counts lines removed as well as lines new or changed", () => {
    const before = Array.from({ length: 50 }, (_, i) => `Line ${i + 1}.`).join("\n");
    const after = before.split("\n").slice(0, 10).join("\n").replace("Line 1.", "Line one.");
    expect(linesChanged(before, after)).toBe("1 of 10 lines new or changed, 40 removed");
    expect(linesChanged(before, before.replace("Line 7.", "Line seven."))).toBe("1 of 50 lines new or changed");
    expect(linesChanged(before, before.split("\n").slice(0, 45).join("\n"))).toBe("5 lines removed");
  });
});

describe("Corillo's own advice to replace a document leads somewhere", () => {
  it("says a long document must be read by lines first", () => {
    const words = spliceRefused(["kept"]);
    expect(words).toContain("replace_document");
    expect(words).toContain("from_line and to_line");
    expect(words).not.toContain(LONG_DASH);
  });
});

// Review of Batch 31, R31-3 and R31-4: the guard doesn't fail open when the text changes under
// the lines read, or when an earlier version the agent never saw is brought back.
describe("replace_document after only part was given, once the text has changed", () => {
  /** Sections 2 to 9, which lie inside the start the take gives. */
  const MIDDLE = Array.from({ length: 8 }, (_, i) => section(i + 2)).join("");

  it("is refused after the agent's own edit took out lines, and it then reads the lines the old refusal named (R31-3)", async () => {
    const { file, call, readAllByLines } = setUp();
    const taken = await call("take_document", { path: REPORT });
    const shown = Number(/its first (\d+) lines/.exec(taken.text)?.[1]);
    expect(REPORT_TEXT.split("\n").slice(0, shown).join("\n")).toContain("## Section 9");
    const edited = await call("edit_document", { path: REPORT, edits: [{ find: MIDDLE, replace: "" }] });
    expect(edited.isError, edited.text.slice(0, 200)).toBe(false);
    // The lines after the start, by their old numbers: some of what it was never given now sits above them.
    await readAllByLines(shown + 1);
    const replaced = await call("replace_document", { path: REPORT, text: "# Report\n\nShort now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(true);
    expect(replaced.text).toContain("only part of report.md");
    expect(file.text).toBe(REPORT_TEXT.replace(MIDDLE, ""));
  });

  it("is refused after the person took out lines and a read gave only that change (R31-3)", async () => {
    const { file, call, readAllByLines } = setUp();
    const taken = await call("take_document", { path: REPORT });
    const shown = Number(/its first (\d+) lines/.exec(taken.text)?.[1]);
    file.text = file.text.replace(MIDDLE, "");
    const read = await call("read_document", { path: REPORT });
    expect(read.text).toContain("Changes to report.md since your last read");
    await readAllByLines(shown + 1);
    const replaced = await call("replace_document", { path: REPORT, text: "# Report\n\nShort now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(true);
    expect(replaced.text).toContain("only part of report.md");
  });

  it("goes through once the lines the refusal names are read", async () => {
    const { call } = setUp();
    await call("take_document", { path: REPORT });
    await call("edit_document", { path: REPORT, edits: [{ find: MIDDLE, replace: "" }] });
    const refused = await call("replace_document", { path: REPORT, text: "# Short\n" });
    const first = Number(/not read yet: (?:from )?line (\d+)/.exec(refused.text)?.[1]);
    expect(first).toBeGreaterThan(0);
    for (let from = first; ; ) {
      const r = await call("read_document", { path: REPORT, from_line: from });
      const next = /read on from line (\d+)/.exec(r.text);
      if (!next) break;
      from = Number(next[1]);
    }
    const replaced = await call("replace_document", { path: REPORT, text: "# Short\n" });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(false);
  });

  it("is refused after an earlier version, unlike the current text, was brought back (R31-4)", async () => {
    const { file, call } = setUp();
    await call("take_document", { path: REPORT });
    await call("edit_document", { path: REPORT, edits: [{ find: "# Report", replace: "# Final report" }] });
    expect(file.text).not.toBe(REPORT_TEXT);
    const back = await call("replace_document", { path: REPORT, from_version: 1 });
    expect(back.isError, back.text.slice(0, 300)).toBe(false);
    expect(back.text).toContain("brought back version 1");
    expect(file.text).not.toContain("# Final report");
    const replaced = await call("replace_document", { path: REPORT, text: "# Report\n\nShort now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 300)).toBe(true);
    expect(replaced.text).toContain("only part of report.md");
  });
});

// Review of Batch 31, R31-5: a long line counts as read only when it was read from its start.
describe("replace_document after a long line was read in parts", () => {
  const ONE_LINE = `${"A sentence on one long line, as some documents are written. ".repeat(1000)}`.trim();

  it("is refused when only the end of the line was read", async () => {
    const { file, call } = setUp(ONE_LINE);
    expect(ONE_LINE.length).toBeGreaterThan(59_000);
    await call("take_document", { path: REPORT });
    const end = await call("read_document", { path: REPORT, from_line: 1, from_character: 59_000 });
    expect(end.isError, end.text.slice(0, 200)).toBe(false);
    const replaced = await call("replace_document", { path: REPORT, text: "Short now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 200)).toBe(true);
    expect(replaced.text).toContain("only part of report.md");
    expect(file.text).toBe(ONE_LINE);
  });

  it("goes through once the line was read in parts from its start to its end", async () => {
    const { call } = setUp(ONE_LINE);
    await call("take_document", { path: REPORT });
    let args: Record<string, unknown> = { path: REPORT, from_line: 1 };
    for (let i = 0; i < 10; i++) {
      const r = await call("read_document", args);
      const next = /from_character (\d+)/.exec(r.text);
      if (!next) break;
      args = { path: REPORT, from_line: 1, from_character: Number(next[1]) };
    }
    const replaced = await call("replace_document", { path: REPORT, text: "Short now.\n" });
    expect(replaced.isError, replaced.text.slice(0, 200)).toBe(false);
  });

  it("is refused when a part in the middle of the line was skipped", async () => {
    const { call } = setUp(ONE_LINE);
    await call("take_document", { path: REPORT });
    const first = await call("read_document", { path: REPORT, from_line: 1 });
    const next = Number(/from_character (\d+)/.exec(first.text)?.[1]);
    expect(next).toBeGreaterThan(1);
    await call("read_document", { path: REPORT, from_line: 1, from_character: next + 5_000 });
    expect((await call("replace_document", { path: REPORT, text: "Short now.\n" })).isError).toBe(true);
  });
});
