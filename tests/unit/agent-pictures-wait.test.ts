// A web picture an agent's reply options would add waits for the person
// (roadmap Batch 18, R18-3), told to Corillo's own list in the same shape the
// document on disk uses: { wait: [addresses] } (roadmap Batch 28, item 3).
//
// Runs Corillo's real link between the agents and the files (agents/host.ts)
// over a throwaway folder, with the window stood in for, as
// agent-file-back.test.ts does.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { OpenDoc } from "../../src/main/doc-on-disk";

// The window's answers come back through ipcMain: kept here so the stand-in window can answer.
const heard = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock("electron", () => ({
  app: { getPath: () => tmpdir(), on: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  clipboard: { writeText: () => {} },
  ipcMain: { handle: () => {}, on: (channel: string, fn: (...args: unknown[]) => void) => heard.set(channel, fn), removeHandler: () => {} },
}));

/** The stand-in window has nothing unsaved: it answers each "save your pending edits" at once. */
const send = (channel: string, ...args: unknown[]) => {
  if (channel === "agent:flush") heard.get("agent:flushed")?.({}, args[0], "saved");
};

const { setUpAgents } = await import("../../src/main/agents/host");
const { forAgents } = await import("../../src/main/doc-on-disk");
const { readText } = await import("../../src/main/files");
const { CommentService } = await import("../../src/main/comment-service");
const { DocumentStore } = await import("../../src/main/store");
const { anchorForQuote } = await import("../../src/main/agents/agent-service");

const TEXT = "# Plan\n\nThe budget is tight.\n";
const CHART = "https://a.test/chart.png";

const made: string[] = [];
const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("an agent's reply options with a web picture", () => {
  it("make the picture wait, told as { wait } to Corillo's list", async () => {
    const top = fs.mkdtempSync(path.join(tmpdir(), "corillo-pictures-wait-"));
    made.push(top);
    const file = path.join(top, "plan.md");
    fs.writeFileSync(file, TEXT);
    const doc: OpenDoc = { id: "tab-1", storeId: "plan", filePath: file, diskText: TEXT };
    const docs = new Map<string, OpenDoc>([[doc.id, doc]]);
    const waited: { storeId: string; change: { wait?: string[]; shown?: string[] } }[] = [];
    const comments = new CommentService(new DocumentStore(path.join(top, "data")), () => {});
    const agents = setUpAgents(
      { docs, openDocument: () => doc, readText, ...forAgents, send, picturesWait: (storeId, change) => waited.push({ storeId, change }) },
      comments,
    );
    closing.push(() => agents.close());
    const thread = comments.add("plan", { kind: "person" }, "Add a chart?", anchorForQuote(TEXT, "The budget is tight."), null);
    const { sessionId } = agents.service.connect({ name: "claude-code" });
    const chart = { label: "With a chart", edits: [{ find: "The budget is tight.", replace: `The budget is tight.\n\n![chart](${CHART})` }] };
    const plain = { label: "Without", edits: [{ find: "The budget is tight.", replace: "The budget is very tight." }] };

    const res = await agents.service.call(sessionId, "reply_to_comment", { path: file, comment_id: thread.id.slice(0, 8), text: "Two options.", options: [chart, plain] });

    expect(res.isError).toBe(false);
    expect(waited).toEqual([{ storeId: "plan", change: { wait: [CHART] } }]);
  });

  it("make nothing wait when no option adds a web picture", async () => {
    const top = fs.mkdtempSync(path.join(tmpdir(), "corillo-pictures-wait-"));
    made.push(top);
    const file = path.join(top, "plan.md");
    fs.writeFileSync(file, TEXT);
    const doc: OpenDoc = { id: "tab-1", storeId: "plan", filePath: file, diskText: TEXT };
    const docs = new Map<string, OpenDoc>([[doc.id, doc]]);
    const waited: unknown[] = [];
    const comments = new CommentService(new DocumentStore(path.join(top, "data")), () => {});
    const agents = setUpAgents({ docs, openDocument: () => doc, readText, ...forAgents, send, picturesWait: (...args) => waited.push(args) }, comments);
    closing.push(() => agents.close());
    const thread = comments.add("plan", { kind: "person" }, "Shorter?", anchorForQuote(TEXT, "The budget is tight."), null);
    const { sessionId } = agents.service.connect({ name: "claude-code" });
    const plain = { label: "Shorter", edits: [{ find: "The budget is tight.", replace: "Money's tight." }] };

    const res = await agents.service.call(sessionId, "reply_to_comment", { path: file, comment_id: thread.id.slice(0, 8), text: "One option.", options: [plain] });

    expect(res.isError).toBe(false);
    expect(waited).toEqual([]);
  });
});
