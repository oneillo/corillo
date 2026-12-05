// A pretend agent tool for the end-to-end tests: it runs Corillo's connector
// (dist/mcp.cjs) the way a real agent tool would, with Electron's program in
// Node mode, and speaks MCP to it over stdin and stdout, through the stand-in
// the real-agent trial uses too (connector-stand-in.ts).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { throwawayStart } from "./helpers";
import { ConnectorStandIn } from "./connector-stand-in";

const ROOT = join(import.meta.dirname, "..", "..");
const ELECTRON = createRequire(import.meta.url)("electron") as string;
export const CONNECTOR = join(ROOT, "dist", "mcp.cjs");

export class AgentSession extends ConnectorStandIn {
  /**
   * Start a session, introduced to Corillo as this agent tool; `tool` adds to the agent tool's settings and sets the folder it works in.
   * A Corillo the connector starts takes on its surroundings, so they are a test's Corillo's (`throwawayStart`): hidden, on `dataDir`,
   * which must be throwaway, with a stand-in home (Batch 22, item 4: C21-T1).
   */
  static async start(
    dataDir: string,
    clientName = "claude-code",
    tool: { env?: Record<string, string>; cwd?: string } = {},
  ): Promise<{ session: AgentSession; init: Record<string, unknown> }> {
    // Whether an agent tool can wait for a review depends on how it was started (see canWaitIn): not on how these tests were.
    const inherited = { ...process.env };
    delete inherited.CLAUDE_CODE_ENTRYPOINT;
    delete inherited.CLAUDE_AUTO_BACKGROUND_TASKS;
    const proc = spawn(ELECTRON, [CONNECTOR], {
      env: throwawayStart({ ...inherited, ...tool.env, ELECTRON_RUN_AS_NODE: "1", CORILLO_USER_DATA: dataDir }),
      cwd: tool.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const session = new AgentSession(proc);
    const init = await session.initialize(clientName, "1.0");
    return { session, init };
  }

  async call(tool: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
    const result = (await this.request("tools/call", { name: tool, arguments: args })) as {
      content: { text: string }[];
      isError: boolean;
    };
    return { text: result.content.map((c) => c.text).join("\n"), isError: result.isError };
  }

  /** Call a tool that should work, and get its text. */
  async ok(tool: string, args: Record<string, unknown> = {}): Promise<string> {
    const r = await this.call(tool, args);
    if (r.isError) throw new Error(`${tool} failed: ${r.text}`);
    return r.text;
  }
}
