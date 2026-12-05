// Batch 27 (make-better-3 row 50, C21-20): the end-to-end tests and the
// real-agent trial each kept their own stand-in for an agent tool speaking to
// Corillo's connector, and the two had drifted: only the trial's told a call
// that the connector had gone, and only the tests' kept progress messages.
// Now both are the one in tests/e2e/connector-stand-in.ts.
//
// Nothing of Corillo's is started here: a small Node program plays the
// connector, answering each line as the real one would.
import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { ConnectorStandIn, STOP_LIMIT_MS } from "../e2e/connector-stand-in";
import { AgentSession } from "../e2e/agent-session";
// @ts-expect-error: a plain JavaScript script, with no types of its own
import { Connector, StandInFailed } from "../../scripts/trial-agent.mjs";

/**
 * The pretend program: "initialize" is answered, "tools/call" answers its
 * tool's name back, except "fail" (refused), "hang" (never answered), "notice"
 * (a progress message first) and "quit" (it ends there, unanswered). A batch
 * gets one answer for all. With "stubborn" it keeps running when its input closes.
 */
const PRETEND = `
const stubborn = process.argv.includes("stubborn");
let buffer = "";
const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf("\\n"); i >= 0; i = buffer.indexOf("\\n")) {
    const m = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (Array.isArray(m)) { say(m.map((c) => ({ jsonrpc: "2.0", id: c.id, result: { content: [{ text: c.params.name }] } }))); continue; }
    if (m.id === undefined) continue;
    if (m.method === "initialize") { say({ jsonrpc: "2.0", id: m.id, result: { serverInfo: { name: "pretend" } } }); continue; }
    const name = m.params.name;
    if (name === "quit") process.exit(0);
    if (name === "hang") continue;
    if (name === "fail") { say({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Refused." } }); continue; }
    if (name === "notice") say({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: m.params._meta?.progressToken, progress: 1, message: "Still here" } });
    say({ jsonrpc: "2.0", id: m.id, result: { content: [{ text: name }], isError: false } });
  }
});
process.stdin.on("end", () => { if (stubborn) setInterval(() => {}, 1000); else process.exit(0); });
process.stderr.write("pretend started\\n");
`;

const started: ChildProcess[] = [];
function pretend(...flags: string[]): ChildProcess {
  const proc = spawn(process.execPath, ["-e", PRETEND, "--", ...flags], { stdio: ["pipe", "pipe", "pipe"] });
  started.push(proc);
  return proc;
}

afterEach(() => {
  for (const proc of started.splice(0)) if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
});

describe("one stand-in for the tests and the trial", () => {
  it("the tests' agent session and the trial's stand-in are both the shared one", () => {
    expect(Object.getPrototypeOf(AgentSession)).toBe(ConnectorStandIn);
    expect(Object.getPrototypeOf(Connector)).toBe(ConnectorStandIn);
  });

  it("speaks to the connector: introduced, calls answered by their own number, progress kept, a batch answered", async () => {
    const s = new ConnectorStandIn(pretend());
    expect(await s.initialize("claude-code", "1")).toEqual({ serverInfo: { name: "pretend" } });
    const [a, b] = await Promise.all([s.request("tools/call", { name: "first" }), s.request("tools/call", { name: "second" })]);
    expect([a.content, b.content]).toEqual([[{ text: "first" }], [{ text: "second" }]]);
    await expect(s.request("tools/call", { name: "fail" })).rejects.toThrow("Refused.");
    const wait = s.begin("notice", {}, { progressToken: "t1" });
    await wait.answer;
    expect(s.progress).toEqual([{ token: "t1", progress: 1, message: "Still here" }]);
    expect((await s.beginBatch([["x", {}], ["y", {}]]).answer).map((r) => r.result?.content)).toEqual([[{ text: "x" }], [{ text: "y" }]]);
    await s.stop();
    expect(s.stderr).toContain("pretend started");
  });

  it("a call open when the connector goes says so, and a call after it is refused at once", async () => {
    const s = new ConnectorStandIn(pretend());
    const open = s.request("tools/call", { name: "hang" });
    const left = s.begin("hang");
    let leftAnswered = false;
    void left.answer.then(() => (leftAnswered = true));
    await expect(s.request("tools/call", { name: "quit" })).rejects.toThrow("The stand-in session ended before it answered.");
    await expect(open).rejects.toThrow("The stand-in session ended before it answered.");
    await expect(s.request("tools/call", { name: "late" })).rejects.toThrow("the stand-in session has ended.");
    expect(leftAnswered).toBe(false); // (a call started and left, as a test leaves a wait, stays open: nothing rejects it unseen)
  });

  it("stop makes a connector that keeps running after its input closes stop within the limit", async () => {
    const s = new ConnectorStandIn(pretend("stubborn"));
    await s.initialize("claude-code", "1");
    const t0 = Date.now();
    await s.stop();
    expect(s.running).toBe(false);
    expect(Date.now() - t0).toBeLessThan(STOP_LIMIT_MS + 5000);
  }, 20_000);

  it("the trial's stand-in names the session and the call when one fails", async () => {
    const c = await new Connector("unused", pretend()).start("codex");
    expect(await c.call("hello", {})).toBe("hello");
    const failed = c.call("fail", {});
    await expect(failed).rejects.toBeInstanceOf(StandInFailed);
    await expect(c.call("fail", {})).rejects.toThrow("codex's tools/call: Refused.");
    await c.stop();
    await expect(c.call("late", {})).rejects.toThrow("codex's tools/call: the stand-in session has ended.");
  });
});
