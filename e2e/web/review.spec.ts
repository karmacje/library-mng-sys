import type { Page } from "@playwright/test";

import { type Batch, newBatch, newRow, type Row } from "../../lib/batch";
import {
  aiCalls,
  alerts,
  allowConsole,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  OWNER,
  queueAi,
  seedBatch,
  signIn,
  test,
  testBoth,
} from "./helpers";

const NON_FICTION = "00000000-0000-4000-8000-000000000010";
const FICTION = "00000000-0000-4000-8000-000000000020";
const FANTASY = "00000000-0000-4000-8000-000000000021";
const MANGA = "00000000-0000-4000-8000-000000000024";

/** A row that has nothing to check. */
const good = (values: Partial<Row>) => newRow({ read: "ok", subgenreId: MANGA, sorted: true, ...values });

const row = (page: Page, n: number) => page.getByRole("group", { name: `Row ${n}`, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const genreOf = (page: Page, n: number) => row(page, n).getByLabel("Genre", { exact: true });
const subgenreOf = (page: Page, n: number) => row(page, n).getByLabel("Sub-genre");

async function open(page: Page, rows: Row[], phase: Batch["phase"] = "review") {
  await signIn(page);
  await seedBatch(page, { ...newBatch(), phase, rows });
  await page.goto("/scan");
  await expect(row(page, 1)).toBeVisible();
}

/** The current batch as the browser has stored it. */
const storedRows = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<Row[]>((resolve, reject) => {
        const opening = indexedDB.open("lkks");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const all = opening.result.transaction("batches").objectStore("batches").getAll();
          all.onsuccess = () => {
            resolve(all.result[0].rows);
            opening.result.close();
          };
        };
      }),
  );

testBoth("highlights", async ({ page }) => {
  await open(page, [
    good({ title: "Dune", author: "Somebody", publisher: "Ace", check: ["title", "author", "publisher", "genre"] }),
    newRow({ read: "unreadable", check: ["title"] }),
    newRow({ read: "non_book", check: ["title"] }),
    good({ title: "No genre", subgenreId: null, sorted: false }),
    good({ title: "Fine" }),
  ]);
  const one = row(page, 1);
  for (const field of ["title", "author", "publisher", "genre"]) {
    const words = one.locator("p").filter({ hasText: `Check the ${field}` });
    await expect(words).toBeVisible();
    await expect(words.locator("svg")).toHaveCount(1); // an icon, not colour alone
  }
  await expect(row(page, 2)).toContainText("This cover could not be read. Retake it or type it in.");
  await expect(row(page, 3)).toContainText("This does not look like a book.");
  await expect(row(page, 4)).toContainText("Choose a genre");
  await expect(row(page, 5)).not.toContainText(/Check|Choose|Type|could not/);
  await expect(button(page, "4 to check")).toBeVisible();
  await expect(button(page, "5 books")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  // An edit removes the highlight of that field only.
  await one.getByLabel("Title").fill("Dune Messiah");
  await expect(one.getByText("Check the title")).toHaveCount(0);
  await expect(one.getByText("Check the author")).toBeVisible();
  await one.getByLabel("Author").fill("Herbert");
  await one.getByLabel("Publisher").fill("Chilton");
  await subgenreOf(page, 1).selectOption({ label: "Graphics" });
  await expect(one).not.toContainText("Check the");
  await row(page, 2).getByLabel("Title").fill("Typed in");
  await expect(row(page, 2)).not.toContainText("could not be read");

  // A number of the summary goes to the first such row.
  await button(page, "3 to check").click();
  await expect(row(page, 2)).toBeFocused();
  await expect(row(page, 2)).toBeInViewport();
});

test("edits survive", async ({ page }) => {
  await open(page, [good({ title: "Dune" }), good({ title: "Emma" }), good({ title: "Last" })]);
  const one = row(page, 1);
  const long = "📚é ".repeat(250); // 1,000 units, the most a field takes
  await one.getByLabel("Title").fill(long);
  await one.getByLabel("Author").fill("<b>Herbert</b>");
  await one.getByLabel("Publisher").fill("Ace");
  await one.getByLabel("Copies").fill("007");
  await genreOf(page, 1).selectOption({ label: "Non-Fiction" });
  await expect(subgenreOf(page, 1)).toHaveValue("");
  await subgenreOf(page, 1).selectOption({ label: "Self-Help, Lifestyle & Practical" });
  await row(page, 2).getByRole("button", { name: "Remove" }).click();
  await page.reload(); // at once, before the delayed write

  await expect(one.getByLabel("Title")).toHaveValue(long);
  await expect(one.getByLabel("Author")).toHaveValue("<b>Herbert</b>");
  await expect(one.getByLabel("Publisher")).toHaveValue("Ace");
  await expect(one.getByLabel("Copies")).toHaveValue("7");
  await expect(genreOf(page, 1)).toHaveValue(NON_FICTION);
  await expect(subgenreOf(page, 1)).toHaveValue("00000000-0000-4000-8000-000000000012");
  await expect(row(page, 2).getByLabel("Title")).toHaveValue("Last");
  await expect(row(page, 3)).toHaveCount(0);
  await expectNoSidewaysScroll(page);

  // Wrong numbers of copies are named, also after a reload.
  for (const wrong of ["", "0", "1.5", "-1", "1000001"]) {
    await one.getByLabel("Copies").fill(wrong);
    await expect(one).toContainText("Whole number, 1 to 1,000,000");
  }
  await page.reload();
  await expect(one).toContainText("Whole number");
  await one.getByLabel("Copies").fill("1000000");
  await expect(one).not.toContainText("Whole number");

  // Undo brings the row back to its place. It is offered until the next action.
  await row(page, 1).getByRole("button", { name: "Remove" }).click();
  await button(page, "Undo").click();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue(long);
  await expect(row(page, 1).getByRole("button", { name: /Enlarge the photo/ })).toBeVisible();
  await row(page, 1).getByRole("button", { name: "Remove" }).click();
  await row(page, 1).getByLabel("Author").fill("x");
  await expect(button(page, "Undo")).toHaveCount(0);
});

test("re-sort", async ({ page, request }) => {
  await open(page, [good({ title: "Dune" }), good({ title: "Emma" })]);
  const bodies: { skip_cache: boolean; items: { title: string }[] }[] = [];
  page.on("request", (sent) => void (sent.url().endsWith("/api/classify") && bodies.push(sent.postDataJSON())));

  await row(page, 1).getByLabel("Title").fill("Dune Messiah");
  await expect(genreOf(page, 1)).toHaveValue(FICTION);
  await expect(subgenreOf(page, 1)).toHaveValue(MANGA); // the title edit kept the genre

  await queueAi(request, { rows: [{ subgenre_id: FANTASY }], delay_ms: 800 });
  await row(page, 1).getByRole("button", { name: "Re-sort" }).dblclick();
  await expect(page.getByRole("status").filter({ hasText: "Sorting row 1" })).toBeAttached();
  await expect(row(page, 1).getByLabel("Title")).toBeDisabled();
  await expect(row(page, 2).getByRole("button", { name: "Re-sort" })).toBeDisabled(); // one at a time
  await expect(button(page, "Save")).toBeDisabled();
  await expect(subgenreOf(page, 1)).toHaveValue(FANTASY);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ skip_cache: true, items: [{ title: "Dune Messiah" }] });
  expect(await aiCalls(request)).toBe(1);

  // A failure changes nothing, and Try again works.
  allowConsole(page, /status of 503/);
  await queueAi(request, { error: "ai_unavailable" });
  await row(page, 2).getByRole("button", { name: "Re-sort" }).click();
  await expect(alerts(page)).toContainText("did not answer");
  await expect(subgenreOf(page, 2)).toHaveValue(MANGA);
  await button(page, "Try again").click();
  await expect(subgenreOf(page, 2)).not.toHaveValue(MANGA);
  await expect(alerts(page)).toHaveCount(0);

  // Without a title there is nothing to sort.
  await row(page, 1).getByLabel("Title").fill("  ");
  await expect(row(page, 1).getByRole("button", { name: "Re-sort" })).toBeDisabled();
});

test("retake", async ({ page, request, photo }) => {
  const first = good({ title: "Old", author: "Old author", copies: 3, check: ["author"] });
  await open(page, [good({ title: "Before" }), first]);
  const picture = () => row(page, 2).getByLabel("New photo of row 2");
  const title = row(page, 2).getByLabel("Title");
  const bodies: { skip_cache: boolean }[] = [];
  page.on("request", (sent) => void (/api\/(extract|classify)$/.test(sent.url()) && bodies.push(sent.postDataJSON())));
  const [, before] = await storedRows(page);
  expect(before.receipt).toBe(first.receipt);

  // A failed retake changes nothing: the AI fails, the photo shows no book, the file is no photo.
  allowConsole(page, /status of 503/);
  async function fails(words: string, file?: Awaited<ReturnType<typeof photo>>) {
    await picture().setInputFiles(file ?? (await photo({ text: words })));
    await expect(alerts(page)).toContainText(words);
    await page.getByRole("button", { name: "Close message" }).click();
    await expect(row(page, 2).getByRole("button", { name: "Retake" })).toBeEnabled();
  }
  await queueAi(request, { error: "ai_unavailable" });
  await fails("did not answer");
  await queueAi(request, {}, { error: "ai_unavailable" }); // the text is read, the genre fails
  await fails("did not answer");
  await queueAi(request, { rows: [{ status: "unreadable", title: "" }] });
  await fails("could not be read");
  await queueAi(request, { rows: [{ status: "non_book", title: "" }] });
  await fails("does not look like a book");
  await fails("", { name: "a.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a photo") });
  await expect(title).toHaveValue("Old");
  await expect(row(page, 2)).toContainText("Check the author");
  expect((await storedRows(page))[1]).toEqual(before);

  bodies.length = 0;
  await queueAi(request, { delay_ms: 800 });
  await picture().setInputFiles(await photo({ text: "e" }));
  await expect(row(page, 2)).toContainText("Reading the new photo of row 2");
  await expect(title).toBeDisabled();
  await expect(title).toHaveValue(`Title ${first.id}`);
  await expect(row(page, 2).getByLabel("Copies")).toHaveValue("3");
  await expect(row(page, 2)).not.toContainText("Check the");
  await expect(row(page, 1).getByLabel("Title")).toHaveValue("Before");
  expect(bodies.map((body) => body.skip_cache)).toEqual([true, true]);
  await expect.poll(async () => (await storedRows(page))[1].title).toBe(`Title ${first.id}`);
  const [, after] = await storedRows(page);
  expect(after).toMatchObject({ id: first.id, receipt: first.receipt, copies: 3 });
  expect(after.coverId).not.toBe(first.coverId);
  await page.reload();
  await expect(row(page, 2).getByRole("button", { name: "Enlarge the photo of row 2" })).toBeVisible();
});

/** A retake that failed must not cost the photo of the retake that works later. */
test("retake keeps its photo when another row changes meanwhile", async ({ page, request, photo }) => {
  await open(page, [good({ title: "One" }), good({ title: "Two" })]);
  allowConsole(page, /status of 503/);
  await queueAi(request, { error: "ai_unavailable" });
  await row(page, 1).getByLabel("New photo of row 1").setInputFiles(await photo({ text: "n" }));
  await expect(alerts(page)).toContainText("did not answer");
  await queueAi(request, { delay_ms: 1500 });
  await button(page, "Try again").click();
  await expect(row(page, 1)).toContainText("Reading the new photo");
  await row(page, 2).getByLabel("Author").fill("typed meanwhile");
  await expect(row(page, 1).getByLabel("Title")).toHaveValue(/^Title /);
  await expect(row(page, 1).getByRole("button", { name: "Enlarge the photo of row 1" })).toBeVisible();
});

test("a running retake goes on while the Catalog is open", async ({ page, request, photo }) => {
  await open(page, [good({ title: "One" }), good({ title: "Two" })]);
  await queueAi(request, { delay_ms: 2000 });
  await row(page, 1).getByLabel("New photo of row 1").setInputFiles(await photo({ text: "n" }));
  await expect(row(page, 1)).toContainText("Reading the new photo");
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect(page).toHaveURL(/catalog/);
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await expect(row(page, 2).getByRole("button", { name: "Retake" })).toBeDisabled(); // still one at a time
  await expect(row(page, 1).getByLabel("Title")).toHaveValue(/^Title /);
  await expect(row(page, 1).getByRole("button", { name: "Enlarge the photo of row 1" })).toBeVisible();
});

test("a retake counts when the scan is continued meanwhile", async ({ page, request, photo }) => {
  await open(page, [good({ title: "One" }), newRow({ author: "Typed" }), newRow()]);
  // Typing only the author does not stop the scan from reading the cover.
  await row(page, 2).getByLabel("Author").fill("Typed in");
  await queueAi(request, { delay_ms: 1000 }, { delay_ms: 4000 }); // the retake, then the scan
  const sent = page.waitForRequest((call) => call.method() === "POST" && call.url().includes("/api/"));
  await row(page, 1).getByLabel("New photo of row 1").setInputFiles(await photo({ text: "n" }));
  await sent;
  const answered = page.waitForResponse((reply) => reply.url().endsWith("/api/classify"));
  await button(page, "Continue scan").click();
  await answered; // the retake is done, the scan is not
  await expect(page.getByText(/^Reading \d/)).toBeVisible();
  await expect(row(page, 1).getByLabel("Title")).toHaveValue(/^Title /);
  await expect(row(page, 1).getByRole("button", { name: "Enlarge the photo of row 1" })).toBeVisible();
  await expect(row(page, 2).getByLabel("Title")).toHaveValue(/^Title /);
  await expect(row(page, 2).getByLabel("Author")).toHaveValue("Typed in");
  await expect(row(page, 3).getByLabel("Title")).toHaveValue(/^Title /);
  await expect(button(page, "3 books")).toBeVisible();
  await expect(page.getByText("to check")).toHaveCount(0);
});

/** The button of the message may belong to a table that is no longer on the screen. */
test("Try again after coming back sorts the text of now", async ({ page, request }) => {
  await open(page, [good({ title: "One" })]);
  allowConsole(page, /status of 503/);
  await queueAi(request, { error: "ai_unavailable" });
  await row(page, 1).getByRole("button", { name: "Re-sort" }).click();
  await expect(alerts(page)).toContainText("did not answer");
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await row(page, 1).getByLabel("Title").fill("Two");
  const sent = page.waitForRequest("**/api/classify");
  await queueAi(request, { rows: [{ subgenre_id: FANTASY }] });
  await button(page, "Try again").click();
  expect((await sent).postDataJSON().items[0].title).toBe("Two");
  await expect(subgenreOf(page, 1)).toHaveValue(FANTASY);
});

testBoth("duplicate decisions", async ({ page, request }) => {
  const existing = { title: "Emma", author: "", publisher: "", subgenre_id: FANTASY, copies: 2 };
  const saved = await request.post("/api/books/save", {
    headers: OWNER,
    data: { request_id: crypto.randomUUID(), items: [{ ...existing, receipt: crypto.randomUUID(), duplicate_action: null }] },
  });
  expect(saved.ok()).toBe(true);
  const catalog = async () => (await (await request.get("/api/books", { headers: OWNER })).json()).items;
  const [book] = await catalog();

  await open(page, [
    good({ title: "Dune", copies: 1 }),
    good({ title: " DUNE ", copies: 2 }),
    good({ title: "dune" }),
    good({ title: "Emma", subgenreId: FANTASY, match: book, copies: 5 }),
  ]);
  await expect(row(page, 2)).toContainText("Same as row 1");
  await expect(row(page, 3)).toContainText("Same as row 1");
  await expect(row(page, 4)).toContainText("Already in the Catalog, 2 copies");
  await expect(genreOf(page, 4)).toBeDisabled();
  await expect(subgenreOf(page, 4)).toBeDisabled();
  await expect(button(page, "3 duplicates")).toBeVisible();
  await expect(page.locator("[aria-pressed=true]")).toHaveCount(0); // nothing chosen in advance
  await expectNoSidewaysScroll(page);
  await expectAccessible(page);

  const sent: unknown[] = [];
  page.on("request", (one) => void (one.url().endsWith("/api/books/save") && sent.push(one.postDataJSON())));
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("Rows 2, 3 and 4 are duplicates: choose Add copy or Skip.");
  await expect(row(page, 2)).toBeFocused();
  await expect(row(page, 2)).toBeInViewport();
  expect(sent).toEqual([]);

  // A row that stops being a duplicate loses its decision.
  await row(page, 2).getByRole("button", { name: "Skip" }).click();
  await row(page, 1).getByLabel("Title").fill("Dune 2"); // another row makes the difference
  await expect(row(page, 2).getByRole("button", { name: "Skip" })).toHaveCount(0);
  await row(page, 1).getByLabel("Title").fill("Dune");
  await expect(page.locator("[aria-pressed=true]")).toHaveCount(0);

  await row(page, 2).getByRole("button", { name: "Add copy" }).dblclick();
  await expect(row(page, 2).getByRole("button", { name: "Add copy" })).toHaveAttribute("aria-pressed", "true");
  await row(page, 3).getByRole("button", { name: "Skip" }).click();
  await expect(row(page, 3)).toContainText("This row will not be saved.");
  await row(page, 4).getByRole("button", { name: "Add copy" }).click();
  await button(page, "Save").click();
  await expect(page.getByText("1 book added, 7 copies added.")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect((sent[0] as { items: { duplicate_action: string | null }[] }).items.map((item) => item.duplicate_action)).toEqual([
    null,
    "add_copy",
    "add_copy",
  ]);
  expect((await catalog()).map((one: { title: string; copies: number }) => [one.title, one.copies])).toEqual([
    ["Dune", 3],
    ["Emma", 7],
  ]);
});

test("the photo enlarges, and Discard asks first", async ({ page }) => {
  await open(page, [good({ title: "Dune" })]);
  const enlarge = button(page, "Enlarge the photo of row 1");
  await enlarge.click();
  await expect(page.getByRole("dialog").getByRole("img", { name: "Cover of row 1" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(enlarge).toBeFocused();

  await button(page, "Discard batch").click();
  await page.getByRole("dialog").getByRole("button", { name: "Keep" }).click();
  await expect(row(page, 1)).toBeVisible();
  await button(page, "Discard batch").click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).dblclick();
  await expect(page.getByText("The batch was discarded.")).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
});

/** Presses Tab until this has the focus. */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>, key = "Tab") {
  for (let presses = 0; presses < 60; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

test("accessible", async ({ page, request }) => {
  await open(page, [
    good({ title: "Dune" }),
    newRow({ read: "unreadable", check: ["title"] }),
    good({ title: "dune" }),
    good({ title: "Gone" }),
  ]);
  await expectAccessible(page);

  await tabTo(page, button(page, "Save"));
  await page.keyboard.press("Enter");
  await expect(alerts(page)).toContainText("Row 2 has no title.");
  await expect(row(page, 2)).toBeFocused();
  await expect(row(page, 2)).not.toHaveCSS("outline-style", "none");
  await expectAccessible(page);

  await tabTo(page, row(page, 2).getByLabel("Title"));
  await page.keyboard.type("Typed");
  await tabTo(page, genreOf(page, 2));
  await page.keyboard.type("Fiction");
  await expect(genreOf(page, 2)).toHaveValue(FICTION);
  await tabTo(page, subgenreOf(page, 2));
  await page.keyboard.type("Manga");
  await expect(subgenreOf(page, 2)).toHaveValue(MANGA);

  await tabTo(page, row(page, 3).getByRole("button", { name: "Add copy" }));
  await page.keyboard.press("Space");
  await tabTo(page, row(page, 4).getByRole("button", { name: "Remove" }));
  await page.keyboard.press("Enter");
  await expect(button(page, "Undo")).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.press("Enter");
  await expect(row(page, 4)).toBeFocused();
  await expect(row(page, 4).getByLabel("Title")).toHaveValue("Gone");

  await tabTo(page, button(page, "Enlarge the photo of row 1"), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(button(page, "Enlarge the photo of row 1")).toBeFocused();

  await tabTo(page, button(page, "Discard batch"));
  await page.keyboard.press("Enter");
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(button(page, "Discard batch")).toBeFocused();

  await tabTo(page, button(page, "Save"), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "3 books added, 1 copy added." })).toBeVisible();
  await expectAccessible(page);
  const books = (await (await request.get("/api/books", { headers: OWNER })).json()).items;
  expect(books).toHaveLength(3);
});
