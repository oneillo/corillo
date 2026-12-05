// A stand-in for an agent tool's side of Corillo's connector (dist/mcp.cjs):
// it speaks MCP to a running connector over its input and output, one JSON
// message a line. The end-to-end tests (agent-session.ts) and the real-agent
// trial (scripts/trial-agent.mjs) both use this one, so a fix reaches both
// (C21-20). Each starts the connector itself, its own way (the tests through
// throwawayStart), and hands the program over.
// Plain enough for Node to run as it is (types only), since the trial is a
// script, not a test.
import type { ChildProcess } from "node:child_process";

/** The connector's answer to one call. */
export interface Answer {
  id: number;
  result?: Record<string, unknown>;
  error?: { code?: number; message: string };
}

/** A message from the connector that isn't an answer: a progress message on a call still running. */
interface Notice {
  method: string;
  params?: { progressToken?: unknown; progress?: number; message?: string };
}

/** How long `stop()` waits for the connector to go once its input is closed, before it makes it stop. */
export const STOP_LIMIT_MS = 3000;

/** A call that waits for its answer: what to do with the answer, and, for an awaited call, with the connector going first. */
interface Waiting {
  answer: (a: Answer) => void;
  ended?: () => void;
}

export class ConnectorStandIn {
  /** The connector's program. */
  readonly proc: ChildProcess;
  /** What the connector wrote to its error output, when it was started with that kept (piped). */
  stderr = "";
  /** Progress messages the connector sent on calls still running (a wait for the review keeps itself alive with them). */
  progress: { token: unknown; progress: number; message?: string }[] = [];
  /** Settles once the connector's program has gone. */
  readonly exited: Promise<void>;
  private nextId = 1;
  private gone = false;
  private buffer = "";
  private waiting = new Map<number, Waiting>();
  /** The answer to the batch sent last, if one comes. */
  private batchWaiting: ((a: Answer[]) => void) | null = null;

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stdout!.setEncoding("utf8");
    proc.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let i = this.buffer.indexOf("\n"); i >= 0; i = this.buffer.indexOf("\n")) {
        const line = this.buffer.slice(0, i);
        this.buffer = this.buffer.slice(i + 1);
        const answer = JSON.parse(line) as Answer | Answer[] | Notice;
        if ("method" in answer) {
          if (answer.method === "notifications/progress") {
            this.progress.push({ token: answer.params?.progressToken, progress: answer.params?.progress ?? 0, message: answer.params?.message });
          }
          continue;
        }
        if (Array.isArray(answer)) {
          this.batchWaiting?.(answer);
          this.batchWaiting = null;
          continue;
        }
        this.waiting.get(answer.id)?.answer(answer);
        this.waiting.delete(answer.id);
      }
    });
    if (proc.stderr) {
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => (this.stderr += chunk));
    }
    this.exited = new Promise((resolve) =>
      proc.once("exit", () => {
        this.gone = true;
        // An awaited call still open will never be answered: it says so rather than hang.
        for (const [id, w] of this.waiting) {
          if (!w.ended) continue;
          w.ended();
          this.waiting.delete(id);
        }
        resolve();
      }),
    );
  }

  /** Whether the connector's program is still running. */
  get running(): boolean {
    return !this.gone;
  }

  send(message: unknown): void {
    this.proc.stdin!.write(JSON.stringify(message) + "\n");
  }

  /** Introduce the session to Corillo as this agent tool, as every agent tool does first: the connector's answer. */
  async initialize(clientName: string, version: string): Promise<Record<string, unknown>> {
    const init = await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: clientName, version } });
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return init;
  }

  /** A call and its result; refused with the connector's reason, or because the connector has gone. */
  request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (!this.running) return reject(new Error("the stand-in session has ended."));
      this.waiting.set(id, {
        answer: (a) => (a.error ? reject(new Error(a.error.message)) : resolve(a.result!)),
        ended: () => reject(new Error("The stand-in session ended before it answered.")),
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /**
   * Start a tool call without waiting for it: its id, to cancel it, and its
   * answer if one comes (if the connector goes first, none does). `meta` goes
   * with it, as Claude Code sends a progress token with every call.
   */
  begin(tool: string, args: Record<string, unknown> = {}, meta?: { progressToken: string | number }): { id: number; answer: Promise<Answer> } {
    const id = this.nextId++;
    const answer = new Promise<Answer>((resolve) => this.waiting.set(id, { answer: resolve }));
    this.send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args, ...(meta ? { _meta: meta } : {}) } });
    return { id, answer };
  }

  /** Start waiting for the person's review, as Claude Code would (with a progress token): its id, and the answer's text when it comes. */
  waitForReview(args: Record<string, unknown> = {}): { id: number; text: Promise<string>; answered: () => boolean } {
    const { id, answer } = this.begin("wait_for_review", args, { progressToken: `wait-${this.nextId}` });
    let done = false;
    const text = answer.then((a) => {
      done = true;
      return (a.result as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
    });
    return { id, text, answered: () => done };
  }

  /** Send tool calls together, as one JSON-RPC batch: their ids, and the batch's answer if one comes. */
  beginBatch(calls: [string, Record<string, unknown>][]): { ids: number[]; answer: Promise<Answer[]> } {
    const messages = calls.map(([tool, args]) => ({ jsonrpc: "2.0", id: this.nextId++, method: "tools/call", params: { name: tool, arguments: args } }));
    const answer = new Promise<Answer[]>((resolve) => (this.batchWaiting = resolve));
    this.send(messages);
    return { ids: messages.map((m) => m.id), answer };
  }

  /** The agent tool cancels a call it sent, as when the person presses Esc. */
  cancel(id: number): void {
    this.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "The person interrupted." } });
  }

  /** The agent tool quits: its input closes and the session ends; made to stop if it hasn't within STOP_LIMIT_MS. */
  async stop(): Promise<void> {
    if (!this.running) return this.exited;
    this.proc.stdin!.end();
    const force = setTimeout(() => this.kill(), STOP_LIMIT_MS);
    await this.exited;
    clearTimeout(force);
  }

  /** Stop it at once (Ctrl-C). */
  kill(): void {
    try {
      this.proc.kill("SIGKILL");
    } catch {
      // gone already
    }
  }
}
