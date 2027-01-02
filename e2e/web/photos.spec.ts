import type { APIRequestContext, Page } from "@playwright/test";

import { type Batch, newBatch, newRow, type Row } from "../../lib/batch";
import type { Book } from "../../lib/types";
import {
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  mockStorage,
  OWNER,
  OWNER_ID,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const MANGA = "00000000-0000-4000-8000-000000000024";

const good = (title: string, values: Partial<Row> = {}) =>
  newRow({ title, read: "ok", subgenreId: MANGA, sorted: true, ...values });
const pathOf = ({ receipt }: { receipt: string }) => `${OWNER_ID}/${receipt}.jpg`;

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const books = (page: Page) => page.getByRole("list", { name: "Books" }).getByRole("listitem");
const small = (page: Page) => page.getByRole("img", { name: "Scanned cover" });
const placeholders = (page: Page) => page.getByRole("img", { name: "No photo" });
const editor = (page: Page) => page.getByRole("dialog", { name: "Edit book" });
const fullSize = (page: Page) => page.getByRole("dialog", { name: "Scanned cover" });
const large = (page: Page) => editor(page).getByRole("button", { name: "Show at full size" });
const toCatalog = (page: Page) => page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();

/** Opens `/scan` with these rows in review, presses Save and waits for the message. */
async function scanAndSave(page: Page, rows: Row[], message: string) {
  await seedBatch(page, { ...newBatch(), phase: "review", rows });
  await page.goto("/scan");
  await button(page, "Save").click();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
}

/** One Book straight into the backend, and the path its photo has if it was saved with one. */
async function addBook(request: APIRequestContext, title: string, photo = true) {
  const receipt = crypto.randomUUID();
  const item = { receipt, title, author: "", publisher: "", subgenre_id: MANGA, copies: 1, photo };
  const data = { request_id: crypto.randomUUID(), items: [{ ...item, duplicate_action: null }] };
  expect((await request.post(`${BACKEND}/api/books/save`, { headers: OWNER, data })).ok()).toBe(true);
  return pathOf(item);
}
const saved = async (request: APIRequestContext): Promise<Book[]> =>
  (await (await request.get(`${BACKEND}/api/books`, { headers: OWNER })).json()).items;

/** Every image on the page has arrived. */
const loaded = (page: Page) =>
  expect
    .poll(() => page.locator("img").evaluateAll((all) => all.every((one) => (one as HTMLImageElement).naturalWidth > 0)))
    .toBe(true);

testBoth("photo in the catalog", async ({ page, request }) => {
  await signIn(page);
  const storage = await mockStorage(page);
  let running = 0;
  let most = 0;
  await page.route("**/storage/v1/object/covers/**", async (route) => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 200));
    running--;
    await route.fallback();
  });
  const rows = Array.from({ length: 6 }, (_, n) => good(`A${n}`));
  await scanAndSave(page, rows, "6 books added.");
  expect(most).toBe(4);
  expect([...storage.files].sort()).toEqual(rows.map(pathOf).sort());

  // A second page of the Catalog, and links that have expired when the first one is shown.
  for (let n = 0; n < 20; n++) storage.files.add(await addBook(request, `B${String(n).padStart(2, "0")}`));
  const signs = () => storage.calls.filter(({ kind }) => kind === "sign");
  storage.fail = ({ kind }) => (kind === "read" && signs().length === 1 ? 400 : undefined);
  allowConsole(page, /status of 400/);
  await toCatalog(page);
  await expect(small(page)).toHaveCount(24);
  await expect.poll(() => signs().length).toBe(2); // signed again, once for the whole page
  await books(page).last().scrollIntoViewIfNeeded();
  await books(page).first().scrollIntoViewIfNeeded();
  await expect(books(page).first().getByRole("img")).toHaveJSProperty("complete", true);
  await expect(books(page).first().getByRole("img")).not.toHaveJSProperty("naturalWidth", 0);
  expect(signs().map(({ paths }) => paths.length)).toEqual([24, 24]);
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  await button(page, "A0").click();
  await expect(large(page).getByRole("img")).toHaveAttribute("src", new RegExp(rows[0].receipt));
  await loaded(page);
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);
  await large(page).click();
  await expect(fullSize(page).getByRole("img")).toHaveAttribute("src", new RegExp(rows[0].receipt));
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(large(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "A0")).toBeFocused();

  await button(page, "Next").click();
  await expect(small(page)).toHaveCount(2);
  expect(signs().map(({ paths }) => paths.length)).toEqual([24, 24, 2]);
});

testBoth("several copies", async ({ page, request }) => {
  await signIn(page);
  await mockStorage(page);
  const again = () => good("Dune", { action: "add_copy" });
  const first = [good("Dune"), again()];
  await scanAndSave(page, first, "1 book added, 1 copy added.");
  // With its match: without one the decision is dropped when the genre list arrives.
  const second = [{ ...again(), match: (await saved(request))[0] }];
  await scanAndSave(page, second, "1 copy added."); // a later scan
  const rows = [...first, ...second];
  expect(await saved(request)).toMatchObject([{ copies: 3, photos: rows.map(pathOf) }]);

  await toCatalog(page);
  await expect(books(page)).toHaveCount(1);
  await expect(books(page).getByText("3 photos")).toBeVisible();
  await button(page, "Dune").click();

  const dialog = editor(page);
  const previous = dialog.getByRole("button", { name: "Previous" });
  const next = dialog.getByRole("button", { name: "Next" });
  async function shows(n: number) {
    await expect(dialog.getByText(`Photo ${n} of 3`)).toBeVisible();
    await expect(large(page).getByRole("img")).toHaveAttribute("src", new RegExp(rows[n - 1].receipt));
  }
  await shows(1);
  await expect(previous).toBeDisabled();
  await next.click();
  await shows(2);
  await next.click();
  await shows(3);
  await expect(next).toBeDisabled();
  await previous.click();
  await shows(2);

  await large(page).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight"); // past the end
  await shows(3);
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await shows(1);
  await loaded(page);
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  // With the keyboard only: to the end with the button, and back with a key.
  await next.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await shows(3);
  await page.keyboard.press("ArrowLeft");
  await shows(2);
});

test("failed upload", async ({ page, request }) => {
  await page.clock.install();
  await signIn(page);
  const storage = await mockStorage(page);
  const rows = [good("Akira"), good("Dune"), good("Emma")];
  const uploads = (row: Row) =>
    storage.calls.filter(({ kind, paths }) => kind === "upload" && paths[0] === pathOf(row)).length;
  storage.fail = ({ kind, paths }) => (kind === "upload" && paths[0] === pathOf(rows[1]) ? 500 : undefined);
  allowConsole(page, /status of 500/);
  await scanAndSave(page, rows, "3 books added. 1 photo could not be kept.");
  expect(rows.map(uploads)).toEqual([1, 2, 1]);
  expect((await saved(request)).map(({ photos }) => photos)).toEqual([[pathOf(rows[0])], [], [pathOf(rows[2])]]);

  // No answer at all: after 30 seconds the Book is saved without its photo.
  storage.fail = ({ kind }) => (kind === "upload" ? "hang" : undefined);
  const last = good("Fargo");
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [last] });
  await page.goto("/scan");
  await button(page, "Save").click();
  await expect.poll(() => uploads(last)).toBe(1);
  await page.clock.fastForward(31_000);
  await expect(page.getByText("1 book added. 1 photo could not be kept.")).toBeVisible();
  expect((await saved(request)).find(({ title }) => title === "Fargo")!.photos).toEqual([]);

  await toCatalog(page);
  await expect(small(page)).toHaveCount(2);
  await expect(placeholders(page)).toHaveCount(2);
});

test("the answer is lost and then no photo can be uploaded", async ({ page, request }) => {
  await signIn(page);
  const storage = await mockStorage(page);
  const row = good("Dune");
  allowConsole(page, /ERR_CONNECTION_RESET/);
  await page.route(
    "**/api/books/save",
    async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [row] });
  await page.goto("/scan");
  await button(page, "Save").click();
  await expect(button(page, "Try again")).toBeVisible();
  storage.fail = ({ kind }) => (kind === "upload" ? 500 : undefined);
  await button(page, "Try again").click();
  // The Book has its photo, so nothing is said about it.
  await expect(page.getByText("1 book was saved earlier.", { exact: true })).toBeVisible();
  expect((await saved(request))[0].photos).toEqual([pathOf(row)]);
});

test("links expire more than once", async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  const storage = await mockStorage(page);
  const again = () => good("Dune", { action: "add_copy" });
  const rows = [good("Dune"), again(), again(), again()];
  await scanAndSave(page, rows, "1 book added, 3 copies added.");
  const signs = () => storage.calls.filter(({ kind }) => kind === "sign").length;
  allowConsole(page, /status of (400|500)/);

  // Storage cannot be asked. The photos come back with the connection.
  storage.fail = ({ kind }) => (kind === "sign" ? 500 : undefined);
  await toCatalog(page);
  await expect(placeholders(page)).toHaveCount(1);
  storage.fail = () => undefined;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(small(page)).toHaveCount(1);
  await loaded(page);

  await button(page, "Dune").click();
  const next = editor(page).getByRole("button", { name: "Next" });
  const shows = async (n: number) => {
    await expect(large(page).getByRole("img")).toHaveAttribute("src", new RegExp(rows[n].receipt));
    await loaded(page);
  };
  await shows(0);
  for (const n of [1, 2]) {
    await page.clock.fastForward(61 * 60_000);
    const before = signs();
    storage.fail = ({ kind }) => (kind === "read" && signs() === before ? 400 : undefined);
    await next.click();
    await expect.poll(signs).toBe(before + 1); // Until then the old link may still be there.
    await shows(n);
    expect(signs()).toBe(before + 1);
  }

  // At full size too, and the dialog stays open.
  await large(page).click();
  const big = fullSize(page).getByRole("img");
  const old = await big.getAttribute("src");
  await page.clock.fastForward(61 * 60_000);
  await big.dispatchEvent("error");
  await expect(big).toHaveAttribute("src", new RegExp(rows[2].receipt));
  await expect(big).not.toHaveAttribute("src", old!);
  await page.keyboard.press("Escape");

  // One that never loads: no endless asking.
  storage.fail = ({ kind, paths }) => (kind === "read" && paths[0] === pathOf(rows[3]) ? 400 : undefined);
  const before = signs();
  await page.clock.fastForward(61 * 60_000);
  await next.click();
  await expect(editor(page).getByText("This photo cannot be shown.")).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(editor(page).getByText("This photo cannot be shown.")).toBeVisible();
  expect(signs() - before).toBe(1);
});

test("no photo", async ({ page, request }) => {
  await signIn(page);
  const storage = await mockStorage(page);
  await addBook(request, "Never had one", false);
  await addBook(request, "Lost one"); // not in Storage
  storage.files.add(await addBook(request, "Still there"));
  await page.goto("/catalog");
  await expect(small(page)).toHaveCount(1);
  await expect(placeholders(page)).toHaveCount(2);
  await expectAccessible(page);

  await button(page, "Never had one").click();
  await expect(editor(page).getByLabel("Title")).toBeVisible();
  await expect(editor(page).getByRole("group", { name: "Photos" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await button(page, "Lost one").click();
  await expect(editor(page).getByText("This photo cannot be shown.")).toBeVisible();
  await expect(large(page)).toHaveCount(0);
  await editor(page).getByRole("group", { name: "Photos" }).getByRole("button").click({ force: true });
  await expect(fullSize(page)).toHaveCount(0);
  await expectAccessible(page);
  expect(storage.calls.filter(({ kind }) => kind === "sign")).toHaveLength(1);
});

test("delete", async ({ page }) => {
  await signIn(page);
  const storage = await mockStorage(page);
  const rows = [good("Dune"), good("Dune", { action: "add_copy" }), good("Emma")];
  await scanAndSave(page, rows, "2 books added, 1 copy added.");
  await toCatalog(page);
  const deletes = () => storage.calls.filter(({ kind }) => kind === "delete");
  const question = page.getByRole("dialog", { name: "Delete this book?" });

  await button(page, "Dune").click();
  await editor(page).getByRole("button", { name: "Delete" }).click();
  await expect(question).toContainText("2 copies and 2 photos will be removed");
  await question.getByRole("button", { name: "Cancel" }).click();
  expect(deletes()).toEqual([]);

  await editor(page).getByRole("button", { name: "Delete" }).click();
  await question.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("The book is deleted.")).toBeVisible();
  await expect.poll(() => [...storage.files]).toEqual([pathOf(rows[2])]);
  expect(deletes().map(({ paths }) => paths.sort())).toEqual([rows.slice(0, 2).map(pathOf).sort()]);
});

test("demo", async ({ page }) => {
  await startDemo(page);
  const storage = await mockStorage(page);
  const batch: Batch = { ...newBatch(), phase: "review", rows: [good("Dune")] };
  await seedBatch(page, batch);
  await page.goto("/scan");
  await button(page, "Save").click();
  await expect(page.getByText("1 book added.", { exact: true })).toBeVisible();
  await toCatalog(page);
  await expect(placeholders(page)).toHaveCount(1);
  await button(page, "Dune").click();
  await editor(page).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete this book?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("The book is deleted.")).toBeVisible();
  expect(storage.calls).toEqual([]);
});

testBoth("cover cards", async ({ page }) => {
  const widths = page.viewportSize()!.width < 500 ? [390] : [1024, 1280];
  await signIn(page);
  await seedBatch(page, { ...newBatch(), rows: Array.from({ length: 7 }, (_, n) => newRow({ title: `B${n}` })) });
  await page.goto("/scan");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("img", { name: /^Cover \d$/ })).toHaveCount(7);
    await loaded(page);
    // Every photo and button lies inside its card.
    const outside = await page
      .getByRole("listitem")
      .filter({ has: page.getByRole("img") })
      .evaluateAll((cards) =>
        cards.flatMap((card) => {
          const box = card.getBoundingClientRect();
          return [...card.querySelectorAll("img, button")].flatMap((one) => {
            const { left, right } = one.getBoundingClientRect();
            return left >= box.left && right <= box.right ? [] : [`${one.outerHTML.slice(0, 80)} in ${box.width} px`];
          });
        }),
      );
    expect(outside, `at ${width} px`).toEqual([]);
    await expectNoSidewaysScroll(page);
  }
  await expectAccessible(page);
});
