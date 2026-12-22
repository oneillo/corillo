// A character written as a reference (&quot;) before a word: the Markdown view and the page agree on where the word is
// (roadmap Batch 31, F31-5; src/core/place.ts, align). Made-up text.
import { test, expect, type Page } from "@playwright/test";
import { openText, selectText, settle, EDITOR } from "./helpers";

const PANEL = ".doc:not([hidden]) aside.comments-panel";
const SOURCE = ".doc:not([hidden]) textarea.source";
const DOC = '# Notes\n\nTom &quot;Tommy&quot; Jones said "hello" twice\n';

const commentButton = (page: Page) => page.getByRole("button", { name: "Comment", exact: true });
const textMarks = (page: Page) => page.locator(".doc:not([hidden]) .source-marks mark").allTextContents();

test("a comment made on a word in the Formatted view is marked on that word in the Markdown view", async () => {
  const run = await openText(DOC);
  const { page } = run;
  await selectText(page, "Jones");
  await commentButton(page).click();
  const box = page.getByRole("textbox", { name: "New comment" });
  await expect(box).toBeFocused();
  await box.fill("Is this his full name?");
  await page.getByRole("button", { name: "Post" }).click();
  await expect(page.locator(`${EDITOR} .comment-range`)).toHaveText(["Jones"]);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(page.locator(SOURCE)).toBeVisible();
  await expect(page.locator(".doc:not([hidden]) .source-marks mark")).toHaveCount(1);
  expect(await textMarks(page), "the words marked in the Markdown text").toEqual(["Jones"]);
  await run.app.close();
});

test("a word selected in the Markdown text gets a comment on that word", async () => {
  const run = await openText(DOC);
  const { page } = run;
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(page.locator(SOURCE)).toBeVisible();
  await page.locator(SOURCE).evaluate((area: HTMLTextAreaElement) => {
    const at = area.value.indexOf("Jones");
    area.focus();
    area.setSelectionRange(at, at + "Jones".length);
  });
  await settle(page);
  await commentButton(page).click();
  for (let i = 0; i < 10; i++) await settle(page);
  const quote = page.locator(`${PANEL} .comment-card.draft .comment-quote`);
  const refused = await page.getByText("Select some words to comment on.").count();
  const said = (await quote.count()) ? await quote.first().textContent() : refused ? "(refused: Select some words to comment on.)" : "(no comment opened)";
  expect(said, "the words the new comment is on").toBe("Jones");
  // The test ends with a comment being written: quit outright, so closing doesn't ask about it.
  await run.app.evaluate(({ app }) => setTimeout(() => app.exit(0), 10)).catch(() => undefined);
  await run.app.close().catch(() => undefined);
});
