// Batch 28, item 1: Batch 27 noted that a diagram typed in the Markdown view
// wasn't drawn on switching back to the formatted view. It is drawn: the test
// that saw it chose View > Markdown a second time, which keeps the Markdown
// view (web-picture-guard.spec.ts now chooses View > Formatted). These hold it
// for each way back: the toolbar's button, Command-/ and View > Formatted; for
// a diagram typed there, one edited there, and one typed then left twice.
import { test, expect, type ElectronApplication, type Page } from "@playwright/test";
import { clickMenu, EDITOR, openText } from "./helpers";

const SOURCE = ".doc:not([hidden]) textarea.source";
const DRAWN = `${EDITOR} .diagram-picture svg`;
const PREVIEW_DRAWN = ".doc:not([hidden]) .preview .diagram-picture svg";
const PLAN = "# Plan\n\nThe steps, from first ask to sending:\n";
const DIAGRAM = "```mermaid\nflowchart LR\n  Ask --> Draft --> Review\n```\n";

const BACK: Record<string, (run: { app: ElectronApplication; page: Page }) => Promise<unknown>> = {
  "the toolbar's button": ({ page }) => page.getByRole("button", { name: "Formatted" }).click(),
  "Command-/": ({ page }) => page.keyboard.press("Meta+/"),
  "View > Formatted": ({ app }) => clickMenu(app, "view-formatted"),
};

const toMarkdown = (page: Page) => page.getByRole("button", { name: "Markdown" }).click();

/** In the formatted view again, with the diagram drawn there (not only in the preview). */
async function drawnOnPage(page: Page, words: string): Promise<void> {
  await expect(page.locator(".doc:not([hidden]).markdown-view")).toHaveCount(0);
  await expect(page.locator(DRAWN)).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(DRAWN)).toHaveCount(1);
  await expect(page.locator(`${EDITOR} .diagram-picture`)).toContainText(words);
}

/** Puts the cursor in the Markdown text just after `after` (at the end when null), and types `words` key by key. */
async function typeIn(page: Page, words: string, after: string | null = null, atOnce = false): Promise<void> {
  const area = page.locator(SOURCE);
  await area.focus();
  await area.evaluate((a, after) => {
    const t = a as HTMLTextAreaElement;
    const at = after === null ? t.value.length : t.value.indexOf(after) + after.length;
    t.setSelectionRange(at, at);
  }, after);
  if (atOnce) await page.keyboard.insertText(words); // one input, so a pause under load can't let the preview draw half of it
  else await page.keyboard.type(words, { delay: 5 });
}

for (const [way, back] of Object.entries(BACK)) {
  test(`a diagram typed in the Markdown view is drawn on going back by ${way}`, async () => {
    const run = await openText(PLAN);
    await toMarkdown(run.page);
    await typeIn(run.page, `\n${DIAGRAM}`);
    // As a person would: the preview draws it while they look, then they go back.
    await expect(run.page.locator(PREVIEW_DRAWN)).toContainText("Review", { timeout: 15_000 });
    await back(run);
    await drawnOnPage(run.page, "Review");
    await expect.poll(run.text).toBe(`${PLAN}\n${DIAGRAM}`);
    await run.app.close();
  });
}

test("a diagram typed in the Markdown view is drawn on going back straight after the last key, before the preview catches up", async () => {
  const run = await openText(PLAN);
  await toMarkdown(run.page);
  await typeIn(run.page, `\n${DIAGRAM}`, null, true);
  await expect(run.page.locator(PREVIEW_DRAWN)).toHaveCount(0); // the preview hasn't caught up yet
  await run.page.keyboard.press("Meta+/");
  await drawnOnPage(run.page, "Review");
  await run.app.close();
});

test("a drawn diagram edited in the Markdown view is drawn again with the edit on going back", async () => {
  const run = await openText(`${PLAN}\n${DIAGRAM}`);
  await expect(run.page.locator(DRAWN)).toBeVisible({ timeout: 15_000 });
  await toMarkdown(run.page);
  await typeIn(run.page, " --> Send", "Review");
  await expect(run.page.locator(PREVIEW_DRAWN)).toContainText("Send", { timeout: 15_000 });
  await run.page.keyboard.press("Meta+ArrowUp"); // the cursor out of the diagram, so the page draws it as it is, not because the cursor came in
  await run.page.keyboard.press("Meta+/");
  await drawnOnPage(run.page, "Send");
  await expect.poll(run.text).toBe(`${PLAN}\n${DIAGRAM.replace("Review", "Review --> Send")}`);
  await run.app.close();
});

test("a diagram typed in the Markdown view stays drawn after going to the Markdown view and back a second time", async () => {
  const run = await openText(PLAN);
  await toMarkdown(run.page);
  await typeIn(run.page, `\n${DIAGRAM}`);
  await expect(run.page.locator(PREVIEW_DRAWN)).toContainText("Review", { timeout: 15_000 });
  await run.page.keyboard.press("Meta+/");
  await drawnOnPage(run.page, "Review");
  await toMarkdown(run.page);
  await expect(run.page.locator(PREVIEW_DRAWN)).toBeVisible({ timeout: 15_000 });
  await run.page.keyboard.press("Meta+/");
  await drawnOnPage(run.page, "Review");
  await run.app.close();
});
