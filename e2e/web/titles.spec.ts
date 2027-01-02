import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";

import { newBatch, newRow } from "../../lib/batch";
import {
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  OWNER,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const MANGA = "00000000-0000-4000-8000-000000000024";
const book = (title: string, author = "") => ({
  receipt: randomUUID(),
  title,
  author,
  publisher: "",
  subgenre_id: MANGA,
  copies: 1,
});

const LONG = "x".repeat(1000);
const HALVES = `${"y".repeat(499)}: ${"z".repeat(499)}`;
/** Each title, and the lines it is shown as. */
const TITLES: [string, string, string?][] = [
  ["The Authentic Career: Following the Path", "The Authentic Career: ", "Following the Path"],
  ["This Woven Kingdom", "This Woven Kingdom"],
  ["Dune: Part: Two", "Dune: ", "Part: Two"],
  ["Ratio a:b", "Ratio a:b"],
  [": odd", ": odd"],
  [LONG, LONG],
  [HALVES, `${"y".repeat(499)}: `, "z".repeat(499)],
];

const button = (page: Page, title: string) =>
  page.getByRole("list", { name: "Books" }).getByRole("button", { name: title, exact: true });
const style = (line: Locator) =>
  line.evaluate((el) => {
    const { color, fontSize, lineHeight } = getComputedStyle(el);
    return { color, size: parseFloat(fontSize), height: parseFloat(lineHeight) };
  });

testBoth("title and subtitle", async ({ page, request }) => {
  await signIn(page);
  const data = { request_id: randomUUID(), items: TITLES.map(([title]) => book(title)) };
  expect((await request.post(`${BACKEND}/api/books/save`, { headers: OWNER, data })).ok()).toBe(true);
  await page.goto("/catalog");

  for (const width of [390, 1024, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [title, first, second] of TITLES) {
      const name = `${width} px, ${title.slice(0, 40)}`;
      // The accessible name and the text are the one full title.
      await expect(button(page, title), name).toHaveJSProperty("textContent", title);
      const lines = button(page, title).locator(":scope > span");
      await expect(lines, name).toHaveCount(second ? 2 : 1);
      await expect(lines.first(), name).toHaveJSProperty("textContent", first);

      const top = (await lines.first().boundingBox())!;
      const main = await style(lines.first());
      // At most 3 lines each, and inside the screen.
      expect(top.height, name).toBeLessThanOrEqual(3 * main.height + 1);
      expect(top.x + top.width, name).toBeLessThanOrEqual(width);
      // A short title takes one line: the colon that is not seen adds none.
      if (title.length < 100) expect(top.height, name).toBeLessThanOrEqual(main.height + 1);
      if (!second) continue;
      await expect(lines.last(), name).toHaveJSProperty("textContent", second);
      const below = (await lines.last().boundingBox())!;
      const sub = await style(lines.last());
      expect(below.y, name).toBeGreaterThanOrEqual(top.y + top.height - 1);
      expect(below.height, name).toBeLessThanOrEqual(3 * sub.height + 1);
      expect(below.x + below.width, name).toBeLessThanOrEqual(width);
      expect(sub.size, name).toBeLessThan(main.size);
      expect(sub.color, name).not.toBe(main.color);
    }
    await expectNoSidewaysScroll(page);
    await expectAccessible(page);
  }
});

const OLD = "THE AUTHENTIC CAREER Following the Path";
const NEW = "The Authentic Career: Following the Path";
const row = (title: string, author: string) =>
  newRow({ read: "ok", subgenreId: MANGA, sorted: true, title, author });

/** Saves a row with the new form of a saved Book, and expects the review table to call it a duplicate. */
async function saveAgain(page: Page) {
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [row(NEW, "Maggie Craddock")] });
  await page.goto("/scan");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("group", { name: "Row 1", exact: true })).toContainText("Already in the Catalog, 1 copy");
}

test("old form is a duplicate", async ({ page, request }) => {
  await signIn(page);
  const data = { request_id: randomUUID(), items: [book(OLD, "MAGGIE CRADDOCK")] };
  expect((await request.post(`${BACKEND}/api/books/save`, { headers: OWNER, data })).ok()).toBe(true);
  allowConsole(page, /status of 409/);
  await saveAgain(page);
});

test("old form is a duplicate in the demo", async ({ page }) => {
  await startDemo(page);
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [row(OLD, "MAGGIE CRADDOCK")] });
  await page.goto("/scan");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("1 book added.")).toBeVisible();
  await saveAgain(page);
});
