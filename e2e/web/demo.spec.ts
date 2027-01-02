import type { APIRequestContext, Locator, Page, Request } from "@playwright/test";

import {
  alerts,
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  mockAuth,
  OWNER,
  type Photo,
  queueAi,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const NOTICE =
  "Photos are sent to Google to be read. On its free plan, Google may use them to improve its products. " +
  "Do not photograph anything private. Your results stay in this browser.";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, n: number) => page.getByRole("group", { name: `Row ${n}`, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const books = (page: Page) => page.getByRole("list", { name: "Books" }).getByRole("listitem");
const menu = (page: Page) => page.getByRole("navigation", { name: "Menu" });
const go = (page: Page, name: "Scan" | "Catalog") => menu(page).getByRole("link", { name }).click();

async function openDemo(page: Page) {
  await startDemo(page);
  await page.goto("/scan");
  await expect(page.getByText("0/5")).toBeVisible();
}

async function upload(page: Page, files: Photo[]) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "Upload").click()]);
  await chooser.setFiles(files);
}

/** What the fake Gemini reads from the next covers. The genre is then its automatic one. */
const reads = (request: APIRequestContext, ...titles: string[]) =>
  queueAi(request, { rows: titles.map((title) => ({ title, author: "", publisher: "" })) });

/** Adds one cover for each title, scans, and waits for the review table. */
async function scan(page: Page, request: APIRequestContext, photos: Photo[], ...titles: string[]) {
  await reads(request, ...titles);
  await upload(page, photos.slice(0, titles.length));
  await expect(page.getByText(`${titles.length}/5`)).toBeVisible();
  await button(page, "Scan").click();
  await expect(row(page, titles.length).getByLabel("Title")).toHaveValue(titles.at(-1)!);
  await expect(button(page, "Save")).toBeEnabled();
}

/** Answers the question before **Re-sort** and **Retake**. It takes no tap in its first half second. */
const agree = (page: Page) =>
  expect(async () => {
    await dialog(page).getByRole("button", { name: "Continue" }).click();
    await expect(dialog(page)).toHaveCount(0, { timeout: 200 });
  }).toPass();

async function save(page: Page, words: string) {
  await button(page, "Save").click();
  await expect(page.getByText(words)).toBeVisible();
}

/** Every request of the page to `/api/`. */
function apiCalls(page: Page) {
  const calls: Request[] = [];
  page.on("request", (one) => void (new URL(one.url()).pathname.startsWith("/api/") && calls.push(one)));
  return calls;
}
const count = (calls: Request[], path: string) => calls.filter((one) => new URL(one.url()).pathname === path).length;

/** What this browser keeps for the demo. */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ rows: number; covers: number; books: string[]; mode: string | null; last: string | null }>(
        (resolve, reject) => {
          const opening = indexedDB.open("lkks");
          opening.onerror = () => reject(opening.error);
          opening.onsuccess = () => {
            const tx = opening.result.transaction(["batches", "covers", "demo_books"]);
            const demo = IDBKeyRange.bound(["demo"], ["demo", []]);
            const batches = tx.objectStore("batches").getAll(demo);
            const covers = tx.objectStore("covers").count(demo);
            const stored = tx.objectStore("demo_books").getAll();
            tx.oncomplete = () => {
              resolve({
                rows: batches.result.flatMap((batch) => batch.rows).length,
                covers: covers.result,
                books: stored.result.flatMap((one) => one.books.map((book: { title: string }) => book.title)),
                mode: localStorage.getItem("lkks-mode"),
                last: localStorage.getItem("lkks-last:demo"),
              });
              opening.result.close();
            };
          };
        },
      ),
  );

const NOTHING = { rows: 0, covers: 0, books: [], mode: null, last: null };

testBoth("from photo to Catalog", async ({ page, request, photo }) => {
  await page.goto("/");
  await button(page, "Try demo").click();
  await expect(page).toHaveURL(/\/scan$/);
  await scan(page, request, [await photo()], "Dune");
  await save(page, "1 book added.");
  await expect.poll(() => kept(page)).toMatchObject({ rows: 0, covers: 0, books: ["Dune"] });
  await go(page, "Catalog");
  await expect(books(page)).toHaveCount(1);
  await expect(books(page)).toContainText("Dune");
  await expectNoSidewaysScroll(page);
  await page.reload();
  await expect(books(page)).toContainText("Dune");
});

test("no owner calls", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await openDemo(page);
  await scan(page, request, [await photo()], "Dune");
  await row(page, 1).getByRole("button", { name: "Re-sort" }).click();
  await agree(page);
  await expect(page.getByRole("status").filter({ hasText: "Row 1 is sorted." })).toBeAttached();
  await save(page, "1 book added.");

  await go(page, "Catalog");
  await expect(books(page)).toHaveCount(1);
  await expect(button(page, "Export CSV")).toHaveCount(0);
  await expect(menu(page).getByRole("link", { name: "Catalog" })).toBeVisible();
  await expect(menu(page).getByRole("link", { name: "Genres" })).toHaveCount(0);

  await button(page, "Dune").click();
  await dialog(page).getByLabel("Title").fill("Dune Messiah");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(books(page)).toContainText("Dune Messiah");
  await button(page, "Dune Messiah").click();
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await dialog(page).last().getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("The Catalog is empty.")).toBeVisible();

  expect(count(calls, "/api/extract")).toBe(1);
  expect(count(calls, "/api/classify")).toBe(2);
  expect(calls.filter((one) => new URL(one.url()).pathname.startsWith("/api/books")).map((one) => one.url())).toEqual([]);
  for (const call of calls) expect(await call.allHeaders(), call.url()).not.toHaveProperty("authorization");
});

test("notice first", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await page.goto("/");
  await button(page, "Try demo").click();
  await expect(page.getByText(NOTICE, { exact: true })).toBeVisible();
  await expect(page.getByText("The demo allows 2 batches a day.", { exact: true })).toBeVisible();
  await upload(page, [await photo()]);
  await expect(page.getByText("1/5")).toBeVisible();
  await expect(page.getByText(NOTICE, { exact: true })).toBeInViewport();
  expect(count(calls, "/api/extract")).toBe(0);
  await reads(request, "Dune");
  await button(page, "Scan").click();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Dune");
  await expect(page.getByText(NOTICE, { exact: true })).toBeVisible();
});

test("five covers", async ({ page, photo }) => {
  await openDemo(page);
  const covers = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => photo({ text: `Book ${n}` })));
  await upload(page, covers);
  await expect(page.getByText("A batch holds 5. 1 cover was not added.")).toBeVisible();
  await expect(page.getByText("5/5")).toBeVisible();
  await expect(page.getByRole("img", { name: /^Cover \d$/ })).toHaveCount(5);
  await upload(page, [covers[5]]);
  await expect(page.getByText("A batch holds 5. 1 cover was not added.")).toBeVisible();
  await expect(page.getByRole("img", { name: /^Cover \d$/ })).toHaveCount(5);
  await expect.poll(() => kept(page)).toMatchObject({ rows: 5, covers: 5 });
  // The message belongs to this batch, not to the next one.
  await button(page, "Scan").click();
  await expect(row(page, 5)).toBeVisible();
  await expect(page.getByText("was not added")).toHaveCount(0);
});

test("daily limit", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  const covers = [await photo({ text: "One" }), await photo({ text: "Two" })];
  await openDemo(page);
  for (const [n, title] of ["First", "Second"].entries()) {
    await scan(page, request, covers, title);
    await save(page, "1 book added.");
    expect(count(calls, "/api/extract")).toBe(n + 1);
    expect(count(calls, "/api/classify")).toBe(n + 1);
  }

  allowConsole(page, /status of 429/);
  await upload(page, covers);
  await expect(page.getByText("2/5")).toBeVisible();
  await button(page, "Scan").click();
  const limit = page.getByRole("alert").filter({ hasText: "The demo limit for today is used up." });
  await expect(limit).toContainText("Your batch is kept.");
  await expect(limit).toContainText(/Come back (in \d+ minutes?|(tomorrow )?at \d{1,2}:\d\d)/);
  expect(count(calls, "/api/extract")).toBe(3);
  expect(count(calls, "/api/classify")).toBe(2);
  await expect(row(page, 2)).toContainText("This cover has not been read yet.");
  await expect.poll(() => kept(page)).toMatchObject({ rows: 2, covers: 2, books: ["First", "Second"] });
  await page.reload();

  for (const [n, title] of ["Third", "Fourth"].entries()) {
    await row(page, n + 1).getByLabel("Title").fill(title);
    await row(page, n + 1).getByLabel("Genre", { exact: true }).selectOption({ label: "Fiction" });
    await row(page, n + 1).getByLabel("Sub-genre").selectOption({ index: 1 });
  }
  // A refused **Re-sort** leaves the row as it was.
  await row(page, 1).getByRole("button", { name: "Re-sort" }).click();
  await agree(page);
  await expect(limit).toBeVisible();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Third");

  // Typed rows are checked against the demo Catalog when they are saved.
  await row(page, 2).getByLabel("Title").fill("First");
  await button(page, "Save").click();
  await expect(page.getByRole("alert").filter({ hasText: "Nothing was saved: 1 book is already" })).toBeVisible();
  await row(page, 2).getByRole("button", { name: "Add copy" }).click();
  await save(page, "1 book added, 1 copy added.");
  await go(page, "Catalog");
  await expect(books(page)).toHaveCount(3);
});

test("duplicate", async ({ page, request, photo }) => {
  const covers = [await photo()];
  await openDemo(page);
  await scan(page, request, covers, "Emma");
  await save(page, "1 book added.");

  await scan(page, request, covers, "Emma");
  await expect(row(page, 1)).toContainText("Already in the Catalog, 1 copy");
  for (const name of ["Add copy", "Skip"]) {
    await expect(row(page, 1).getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
  }
  await button(page, "Save").click();
  await expect(page.getByRole("alert").filter({ hasText: "Row 1 is a duplicate: choose Add copy or Skip." })).toBeVisible();
  await row(page, 1).getByRole("button", { name: "Add copy" }).click();
  await save(page, "1 copy added.");
  await go(page, "Catalog");
  await expect(books(page)).toHaveCount(1);
  await expect(books(page)).toContainText("Copies2");

  // The day's two tries are used: a new day on the server, the demo Catalog is in the browser.
  expect((await request.post(`${BACKEND}/__test/reset`)).ok()).toBe(true);
  await go(page, "Scan");
  await scan(page, request, covers, "Emma");
  await expect(row(page, 1)).toContainText("Already in the Catalog, 2 copies");
  await row(page, 1).getByRole("button", { name: "Skip" }).click();
  await button(page, "Save").click();
  await dialog(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByText("The batch was discarded.")).toBeVisible();
  await go(page, "Catalog");
  await expect(books(page)).toHaveCount(1);
  await expect(books(page)).toContainText("Copies2");
});

test("apart from the owner", async ({ page, context, request, photo }) => {
  const covers = [await photo()];
  await openDemo(page);
  await scan(page, request, covers, "Demo only");
  await save(page, "1 book added.");
  await upload(page, covers);
  await expect(page.getByText("1/5")).toBeVisible();
  await expect.poll(() => kept(page)).toMatchObject({ rows: 1, covers: 1, books: ["Demo only"] });

  await mockAuth(page);
  await page.goto("/");
  await button(page, "Sign in").click();
  await dialog(page).getByLabel("Email").fill("owner@example.test");
  await dialog(page).getByLabel("Password").fill("test-password");
  await dialog(page).getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/scan$/);
  await expect(page.getByText("0/30")).toBeVisible();
  await expect(page.getByText(NOTICE)).toHaveCount(0);
  await go(page, "Catalog");
  await expect(page.getByText("The Catalog is empty.")).toBeVisible();
  const owned = await (await request.get("/api/books", { headers: OWNER })).json();
  expect(owned.total).toBe(0);

  // Signing out is not **Leave demo**: the demo is as it was.
  await menu(page).getByRole("button", { name: "Sign out" }).click();
  await button(page, "Try demo").click();
  await expect(page.getByText("1/5")).toBeVisible();

  await menu(page).getByRole("button", { name: "Leave demo" }).click();
  await expect(dialog(page)).toContainText("will be deleted from this device");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("1/5")).toBeVisible();
  expect(await kept(page)).toMatchObject({ rows: 1, covers: 1, books: ["Demo only"], mode: "demo" });

  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  await context.setOffline(true);
  await menu(page).getByRole("button", { name: "Leave demo" }).click();
  await dialog(page).getByRole("button", { name: "Leave and delete" }).click();
  await expect(button(page, "Try demo")).toBeVisible();
  await expect.poll(() => kept(page)).toEqual(NOTHING);
  await button(page, "Try demo").click();
  await expect(page.getByText("0/5")).toBeVisible();
});

test("Re-sort and Retake ask first", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await openDemo(page);
  await scan(page, request, [await photo()], "Dune");
  const newPhoto = await photo({ text: "Again" });
  const sort = row(page, 1).getByRole("button", { name: "Re-sort" });
  const pick = () => row(page, 1).getByLabel("New photo of row 1").setInputFiles(newPhoto);

  for (const [title, ask] of [["Re-sort row 1?", () => sort.click()], ["Retake row 1?", pick]] as const) {
    await ask();
    await expect(dialog(page)).toContainText(title);
    await expect(dialog(page)).toContainText("This uses one of today's two tries.");
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  expect([count(calls, "/api/extract"), count(calls, "/api/classify")]).toEqual([1, 1]);

  await reads(request, "Emma");
  await pick();
  await agree(page);
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Emma");
  await expect(sort).toBeEnabled();
  expect([count(calls, "/api/extract"), count(calls, "/api/classify")]).toEqual([2, 2]);
});

test("the second half of a double tap does not answer the question", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await openDemo(page);
  await scan(page, request, [await photo()], "Dune");
  // Both taps in the page itself, so that a slow computer cannot pull them apart.
  await row(page, 1).getByRole("button", { name: "Re-sort" }).evaluate(async (sort: HTMLElement) => {
    sort.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const all = [...document.querySelectorAll<HTMLElement>("dialog button")];
    all.find((one) => one.textContent === "Continue")!.click();
  });
  await expect(dialog(page)).toContainText("Re-sort row 1?");
  await agree(page);
  await expect.poll(() => count(calls, "/api/classify")).toBe(2);
});

test("a Retake keeps the new text when only the sortings are used up", async ({ page, request, photo }) => {
  await openDemo(page);
  await scan(page, request, [await photo()], "Dune");
  const sort = row(page, 1).getByRole("button", { name: "Re-sort" });
  await sort.click();
  await agree(page);
  await expect(page.getByRole("status").filter({ hasText: "Row 1 is sorted." })).toBeAttached();

  allowConsole(page, /status of 429/);
  await reads(request, "Emma");
  await row(page, 1).getByLabel("New photo of row 1").setInputFiles(await photo({ text: "Again" }));
  await agree(page);
  await expect(alerts(page)).toContainText("The demo limit for today is used up.");
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Emma");
  await expect(row(page, 1)).toContainText("Choose a genre");
});

test("a reload in the middle of a scan uses no second try", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await openDemo(page);
  await upload(page, [await photo()]);
  await expect(page.getByText("1/5")).toBeVisible();
  let arrived = () => {};
  const done = new Promise<void>((resolve) => (arrived = resolve));
  // The server reads the cover, and the page is reloaded before it hears of it.
  await page.route("**/api/extract", async (route) => void (await route.fetch(), arrived()), { times: 1 });
  await reads(request, "Dune");
  await button(page, "Scan").click();
  await done;
  await page.reload();
  await button(page, "Continue scan").click();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Dune");
  const ids = calls.filter((one) => one.url().endsWith("/api/extract")).map((one) => one.postDataJSON().request_id);
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);

  // Back to the welcome page and in again: the batch is there.
  await save(page, "1 book added.");
  await upload(page, [await photo({ text: "Next" })]);
  await expect(page.getByText("1/5")).toBeVisible();
  await page.goto("/");
  await button(page, "Try demo").click();
  await expect(page.getByText("1/5")).toBeVisible();
});

testBoth("double taps send and save nothing twice", async ({ page, request, photo }) => {
  const calls = apiCalls(page);
  await page.goto("/");
  await button(page, "Try demo").dblclick();
  await expect(page.getByText("0/5")).toBeVisible();
  await reads(request, "Dune");
  await upload(page, [await photo()]);
  await expect(page.getByText("1/5")).toBeVisible();
  await button(page, "Scan").dblclick();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Dune");
  await button(page, "Save").dblclick();
  await expect(page.getByText("1 book added.")).toBeVisible();
  expect([count(calls, "/api/extract"), count(calls, "/api/classify")]).toEqual([1, 1]);
  await go(page, "Catalog");
  await expect(books(page)).toContainText("Copies1");
  await menu(page).getByRole("button", { name: "Leave demo" }).dblclick();
  await expect(dialog(page)).toContainText("Leave the demo?");
  await dialog(page).getByRole("button", { name: "Leave and delete" }).dblclick();
  await expect.poll(() => kept(page)).toMatchObject({ rows: 0, covers: 0, books: [] });
});

test("long titles and emoji fit on a narrow screen", async ({ page, request, photo }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openDemo(page);
  await scan(page, request, [await photo()], "Dune");
  const long = "📚".repeat(20) + "W".repeat(960); // 1,000 as the input counts them
  await row(page, 1).getByLabel("Title").fill(long);
  await row(page, 1).getByLabel("Author").fill("<b>not bold</b> 👩‍👩‍👧");
  await expectNoSidewaysScroll(page);
  await save(page, "1 book added.");
  await go(page, "Catalog");
  await expect(books(page)).toContainText("<b>not bold</b>");
  await expectNoSidewaysScroll(page);
  await books(page).getByRole("button").click();
  await expect(dialog(page).getByLabel("Title")).toHaveValue(long);
  await dialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(dialog(page).last()).toContainText("This cannot be undone.");
  await expectNoSidewaysScroll(page);
});

test("two demo tabs", async ({ page, context, photo }) => {
  await openDemo(page);
  await upload(page, [await photo()]);
  await expect(page.getByText("1/5")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/scan");
  await expect(other.getByText("This batch is open in another tab.")).toBeVisible();
  await expect(other.getByText(NOTICE)).toBeVisible();

  // Leaving in the second tab ends the demo in both.
  await menu(other).getByRole("button", { name: "Leave demo" }).click();
  await dialog(other).getByRole("button", { name: "Leave and delete" }).click();
  await expect(button(other, "Try demo")).toBeVisible();
  await expect(button(page, "Try demo")).toBeVisible();
  await expect.poll(() => kept(page)).toEqual(NOTHING);
});

/** Moves the focus with Tab until it is on `target`. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let n = 0; n < 60; n++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab does not reach ${target}`);
}

testBoth("accessible demo with the keyboard only", async ({ page, request, photo }) => {
  await openDemo(page);
  await expectAccessible(page);
  await scan(page, request, [await photo()], "Dune");
  const sort = row(page, 1).getByRole("button", { name: "Re-sort" });
  await tabTo(page, sort);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText("two tries");
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(sort).toBeFocused();

  await tabTo(page, button(page, "Save"));
  await page.keyboard.press("Enter");
  await expect(page.getByText("1 book added.")).toBeVisible();
  const leave = menu(page).getByRole("button", { name: "Leave demo" });
  await tabTo(page, leave);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toContainText("Leave the demo?");
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(leave).toBeFocused();
  await page.keyboard.press("Enter");
  await tabTo(page, dialog(page).getByRole("button", { name: "Leave and delete" }));
  await page.keyboard.press("Enter");
  await expect(button(page, "Try demo")).toBeVisible();
});

