// Batch 27, G21-1's guard: the window asks the web only for what it may.
// From a page, only an address he showed, or one the window said it was
// drawing (found by the scan in what it draws) that doesn't wait, goes; any
// other request a page makes is refused, so a spelling no scan reads fails
// closed (diagram-addresses.spec.ts has those spellings). These are the other
// side: every picture he asked for still loads. His own pictures, typed and
// not yet saved, on the page and in a diagram; one only an earlier version
// holds, in History, after Corillo starts again; one whose site sends it on
// from another address; and a picture from a web page he pastes.
//
// Nothing leaves this Mac: the pictures are on 127.0.0.1 (picture-server.ts).
import { test, expect } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clickMenu, cursorAtEnd, launch, ONE_SCALE, openAlso, openText, paste, tabState, EDITOR, type Running } from "./helpers";
import { AgentSession } from "./agent-session";
import { pictureServer, trustLocalServer } from "./picture-server";

const PLAN = "# Plan\n\nThe offer to Acme is 41,500 dollars, not yet public.\n\nNext steps follow.\n";

/** Start the app again on the same document and data folder, as after quitting. */
async function relaunch(run: Running): Promise<Running> {
  await run.app.close();
  const { app, thrown } = await launch({
    args: [ONE_SCALE, ".", run.file],
    env: { ...process.env, CORILLO_USER_DATA: run.dataDir, CORILLO_HIDDEN: "1", CORILLO_HOME: mkdtempSync(join(tmpdir(), "corillo-home-")) },
  });
  const page = await app.firstWindow();
  await page.waitForSelector(".ProseMirror");
  await trustLocalServer(app);
  return { ...run, app, page, thrown };
}

test("fails closed: an address no picture in the window was drawn with isn't asked for, whatever in the window asks", async () => {
  const web = await pictureServer();
  const run = await openText(PLAN, { name: "plan.md" });
  await trustLocalServer(run.app);
  // A way to the web nobody thought of: a picture made by code in the window, at an address no document holds.
  await run.page.evaluate((src) => {
    const img = new Image();
    img.src = src;
    document.body.append(img);
  }, `${web.origin}/nobody-drew-this.png?q=41500`);
  await run.page.waitForTimeout(1500);
  const connections = web.connections();
  await run.app.close();
  await web.close();
  expect(connections).toBe(0);
});

test("a picture and a diagram's picture he types load at once, before they're saved, on the page and in the Markdown view's preview", async () => {
  const web = await pictureServer();
  const run = await openText(PLAN, { name: "plan.md" });
  await trustLocalServer(run.app);
  await clickMenu(run.app, "view-markdown");
  const area = run.page.locator(".doc:not([hidden]) textarea.source");
  await area.focus();
  await run.page.keyboard.press("Meta+ArrowDown");
  const code = ["```mermaid", "flowchart LR", `  A@{ img: "${web.origin}/shape.png", label: "Chart", w: 40, h: 30 }`, "  A --> B[Next]", "```"].join("\n");
  await run.page.keyboard.insertText(`\n![typed](${web.origin}/typed.png)\n\n${code}\n`);
  await expect(run.page.locator(".doc:not([hidden]) .preview .picture img")).toHaveJSProperty("naturalWidth", 40);
  const diagram = run.page.locator(".doc:not([hidden]) .preview .diagram");
  await expect(diagram.locator(".diagram-picture svg")).toBeVisible({ timeout: 15_000 });
  await expect(diagram.locator(".picture.waiting")).toHaveCount(0);
  await expect.poll(() => web.asked.includes("/shape.png"), { timeout: 15_000 }).toBe(true);
  await clickMenu(run.app, "view-formatted"); // back to the page (View > Markdown again would keep the Markdown view)
  await expect(run.page.locator(".doc:not([hidden]).markdown-view")).toHaveCount(0);
  await expect(run.page.locator(`${EDITOR} .picture img`)).toHaveJSProperty("naturalWidth", 40);
  const onPage = run.page.locator(`${EDITOR} .diagram`);
  await expect(onPage.locator(".diagram-picture svg")).toBeVisible({ timeout: 15_000 });
  await expect(onPage.locator(".picture.waiting")).toHaveCount(0);
  await run.app.close();
  await web.close();
  expect(web.asked).toContain("/typed.png");
});

test("his own diagram's picture from the web, in a document he opens, is drawn on the page", async () => {
  const web = await pictureServer();
  const run = await openText("# Start\n", { name: "start.md" });
  await trustLocalServer(run.app);
  const code = ["```mermaid", "flowchart LR", `  A@{ img: "${web.origin}/own-shape.png", label: "Chart", w: 40, h: 30 }`, "  A --> B[Next]", "```"].join("\n");
  await openAlso(run, "plan.md", `${PLAN}\n${code}\n`);
  const diagram = run.page.locator(".doc:not([hidden]) .page.editor .diagram");
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram.locator(".diagram-picture svg")).toBeVisible({ timeout: 15_000 });
  await expect(diagram.locator(".picture.waiting")).toHaveCount(0);
  await expect.poll(() => web.asked.includes("/own-shape.png"), { timeout: 15_000 }).toBe(true);
  await run.app.close();
  await web.close();
});

test("his own picture that only an earlier version holds shows in History after Corillo starts again; an agent's that waits still doesn't", async () => {
  test.setTimeout(60_000);
  const web = await pictureServer();
  const mine = `![mine](${web.origin}/mine.png)`;
  let run = await openText("# Start\n", { name: "start.md" });
  await trustLocalServer(run.app);
  run = { ...run, file: await openAlso(run, "plan.md", `${PLAN}\n${mine}\n`) };
  await expect(run.page.locator(`${EDITOR} .picture img`)).toHaveJSProperty("naturalWidth", 40);
  const { session } = await AgentSession.start(run.dataDir, "claude-code");
  await session.ok("take_document", { path: run.file });
  await session.ok("edit_document", {
    path: run.file,
    edits: [
      { find: "# Plan", replace: `# Plan\n\n![theirs](${web.origin}/theirs.png?q=41500)` },
      { find: `\n\n${mine}`, replace: "" },
    ],
  });
  await session.ok("finish_editing", { path: run.file, request: "Their chart, not mine." });
  await session.stop();
  await expect(run.page.locator(".doc:not([hidden]) .picture.waiting")).toHaveCount(1);

  run = await relaunch(run);
  await expect(run.page.locator(".doc:not([hidden]) .picture.waiting")).toHaveCount(1);
  const before = web.asked.filter((p) => p === "/mine.png").length;
  await run.page.getByRole("button", { name: "History", exact: true }).click();
  const pass = run.page.locator(".doc:not([hidden]) .history-panel .history-item").filter({ hasText: "Claude" });
  await pass.click();
  // His picture, struck through where the agent's change took it out, loads; the agent's is a marker.
  const removed = run.page.locator(".doc:not([hidden]) .version-view :is(del, .diff-removed-block) img");
  await expect(removed).toHaveJSProperty("naturalWidth", 40);
  await expect(run.page.locator(".doc:not([hidden]) .version-view .picture.waiting")).toHaveCount(1);
  await run.page.waitForTimeout(1000);
  const asked = [...web.asked];
  await run.app.close();
  await web.close();
  expect(asked.filter((p) => p === "/mine.png").length).toBeGreaterThan(before);
  expect(asked.filter((p) => p.startsWith("/theirs.png"))).toEqual([]);
});

// The review of Batch 27, B27-1: his own picture, turned down while it waited
// in another document he had open, loads once that document is closed and the
// picture is drawn again, without closing his tab.
test("his picture that waited in a document he closed loads when it's drawn again", async () => {
  test.setTimeout(60_000);
  const web = await pictureServer();
  const both = `${web.origin}/both.png`;
  const run = await openText(PLAN, { name: "theirs.md" });
  await trustLocalServer(run.app);
  const { session } = await AgentSession.start(run.dataDir, "claude-code");
  await session.ok("take_document", { path: run.file });
  await session.ok("edit_document", { path: run.file, edits: [{ find: "# Plan", replace: `# Plan\n\n![theirs](${both})` }] });
  await session.ok("finish_editing", { path: run.file, request: "Their chart." });
  await session.stop();
  await expect(run.page.locator(".doc:not([hidden]) .picture.waiting")).toHaveCount(1);
  await openAlso(run, "mine.md", `# Mine\n\n![mine](${both})\n`);
  await expect(run.page.locator(`${EDITOR} .picture.missing`)).toHaveCount(1); // it waits in theirs.md, open now
  await run.page.locator('.tab[title$="/theirs.md"]').click();
  await clickMenu(run.app, "close-tab");
  await expect.poll(async () => (await tabState(run.page)).names).toEqual(["mine.md"]);
  expect(web.asked.filter((p) => p === "/both.png")).toEqual([]);
  await clickMenu(run.app, "view-markdown"); // drawn again, in the preview
  await expect(run.page.locator(".doc:not([hidden]) .preview .picture img")).toHaveJSProperty("naturalWidth", 40);
  await run.app.close();
  await web.close();
  expect(web.asked).toContain("/both.png");
});

test("a picture of his whose site sends it on from another address loads", async () => {
  const web = await pictureServer();
  const run = await openText(PLAN, { name: "plan.md" });
  await trustLocalServer(run.app);
  await clickMenu(run.app, "view-markdown");
  const area = run.page.locator(".doc:not([hidden]) textarea.source");
  await area.focus();
  await run.page.keyboard.press("Meta+ArrowDown");
  await run.page.keyboard.insertText(`\n![again](${web.origin}/moved/again.png)\n`);
  await expect(run.page.locator(".doc:not([hidden]) .preview .picture img[src$='again.png']")).toHaveJSProperty("naturalWidth", 40);
  const asked = [...web.asked];
  await run.app.close();
  await web.close();
  expect(asked).toEqual(expect.arrayContaining(["/moved/again.png", "/again.png"]));
});

test("a picture in content he pastes from a web page is fetched and kept with the document", async () => {
  const web = await pictureServer();
  const run = await openText(PLAN, { name: "plan.md" });
  await trustLocalServer(run.app);
  await cursorAtEnd(run.page, "Next steps follow.");
  await paste(run.page, { "text/html": `<p>From the site:</p><p><img src="${web.origin}/pasted.png" alt="Pasted" width="40" height="30"></p>` });
  await expect(run.page.locator(`${EDITOR} .picture img[src^='file:']`)).toHaveJSProperty("naturalWidth", 40);
  await run.app.close();
  await web.close();
  expect(web.asked).toContain("/pasted.png");
});
