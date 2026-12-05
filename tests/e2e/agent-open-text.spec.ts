// A text file the person has open whose name doesn't end in .md, .markdown, .mdown or .txt, at the agents' door,
// against the hidden app (the review of Batch 21, G21-4; its proof, review/batch-21/proofs/guards/agents-door.spec.ts,
// moved here in roadmap Batch 26). Before, the ending was checked before Corillo looked for the open document, so
// the agent was refused with "Corillo works on Markdown files (ending in .md)." though the person had it open.
import { test, expect } from "@playwright/test";
import { openText } from "./helpers";
import { AgentSession } from "./agent-session";

const PLAN = "# Plan\n\nThe offer to Acme is 41,500 dollars, not yet public.\n\nNext steps follow.\n";

for (const name of ["plan.text", "NOTES"]) {
  test(`an agent can take ${name}, a text file the person has open in Corillo`, async () => {
    const run = await openText(PLAN, { name });
    const { session } = await AgentSession.start(run.dataDir, "claude-code");
    const listed = await session.ok("list_documents");
    const taken = await session.call("take_document", { path: run.file });
    const read = await session.call("read_document", { path: run.file });
    await run.app.close();
    await session.stop();
    expect(listed).toContain(name); // Corillo itself tells the agent the document is open
    expect({ taken: taken.isError ? taken.text : "taken", read: read.isError ? read.text : "read" }).toEqual({ taken: "taken", read: "read" });
  });
}
