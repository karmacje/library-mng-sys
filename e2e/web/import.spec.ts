import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { APIRequestContext, Locator, Page } from "@playwright/test";

import {
  alerts,
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  failApi,
  OWNER,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const HISTORY = "00000000-0000-4000-8000-000000000011";
const LITERARY = "00000000-0000-4000-8000-000000000022";
const MANGA = "00000000-0000-4000-8000-000000000024";

type Cell = string | number | null;
/** Lists side by side in each tab: `{ tab: { name: [[title, author, publisher, copies], …] } }`. */
type Tabs = Record<string, Record<string, Cell[][]>>;

const PYTHON = `
import io, json, sys, openpyxl
book = openpyxl.Workbook()
book.remove(book.active)
for tab, lists in json.load(sys.stdin.buffer).items():
    sheet = book.create_sheet(tab)
    for i, (name, rows) in enumerate(lists.items()):
        left = 1 + 5 * i
        sheet.cell(1, left, name)
        for r, row in enumerate([["BOOK TITLE", "AUTHOR", "PUBLISHER", "COPIES"], *rows], start=2):
            for c, value in enumerate(row):
                sheet.cell(r, left + c, value)
out = io.BytesIO()
book.save(out)
sys.stdout.buffer.write(out.getvalue())
`;

/** A small Excel file, made by the openpyxl of the backend. */
function workbook(tabs: Tabs) {
  const backend = resolve(test.info().project.testDir, "../../backend");
  const own = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
  const python = resolve(backend, process.env.PYTHON || own);
  return execFileSync(python, ["-c", PYTHON], { input: JSON.stringify(tabs), cwd: backend });
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Import books" });
const importButton = (page: Page) => page.getByRole("button", { name: /^Import \d/ });
const status = (page: Page) => dialog(page).getByRole("status").locator("p");
const press = (where: Locator, name: string | RegExp) => where.getByRole("button", { name, exact: true }).click();
/** Opens the flagged rows of one kind, and gives them. */
async function flagged(page: Page, name: string) {
  const group = dialog(page).locator("details").filter({ has: page.locator("summary", { hasText: name }) });
  await group.locator("summary").click();
  return group;
}
/** A flagged row, or all rows of a case, by its first words. */
const row = (where: Locator, name: string | RegExp) => where.getByRole("group", { name }).first();
/** One list of the preview. */
const list = (page: Page, name: string) => dialog(page).getByRole("group", { name, exact: true });
const books = (page: Page) => page.getByRole("list", { name: "Books" });
const stored = async (request: APIRequestContext) =>
  (await (await request.get(`${BACKEND}/api/books`, { headers: OWNER })).json()).items;

const open = (page: Page) => page.getByRole("button", { name: "Import", exact: true }).click();

async function choose(page: Page, buffer: Buffer) {
  await open(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose Excel file" }).click();
  await (await chooser).setFiles({ name: "shelf.xlsx", mimeType: "application/octet-stream", buffer });
}

test("demo", async ({ page }) => {
  await startDemo(page);
  await page.goto("/catalog");
  await expect(page.getByText("No books yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Import" })).toHaveCount(0);
  await expect(page.getByLabel("Excel file")).toHaveCount(0);
});

testBoth("import", async ({ page, request }) => {
  // A name without a space, to see that it wraps.
  const long = "Bookshelf".repeat(9);
  const file = workbook({
    "SHELF ONE": {
      Manga: [
        ["Paper Lantern", "Ann Reed", null, 2],
        ["  paper  lantern ", "ann reed", null, "3 pcs"],
        ["Night Ferry"],
        [null, "Nobody"],
      ],
      Graphics: [["Salt Road"]],
    },
    "SHELF TWO": { [long]: [["Glass Harbour", null, null, "2 copies"]] },
  });
  await signIn(page);
  await page.goto("/catalog");
  await expect(page.getByText("No books yet.")).toBeVisible();
  await choose(page, file);

  await expect(dialog(page).getByText("Nothing is saved yet.", { exact: true })).toBeVisible();
  await expect(status(page)).toHaveText([
    "4 new books, with 9 copies.",
    "1 row repeats a book of this file. Its copies are added up.",
    "1 row cannot be imported.",
  ]);
  await expect(list(page, "Manga")).toContainText("4 rows: 2 new, 1 repeated, 1 cannot be imported");
  await expect(list(page, "Manga").getByLabel("Genre")).toHaveValue(MANGA);
  await expect(list(page, long).getByLabel("Genre")).toHaveValue("");
  const untitled = await flagged(page, "No title");
  await expect(untitled.locator("dt")).toHaveText(["Edit", "Do not import", "If you skip this"]);
  await expect(row(untitled, "No title")).toContainText("Row 6 of Manga, tab SHELF ONE");
  await expect(dialog(page)).toContainText("1 row cannot be imported. You can still import the rest.");
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
  // The dialog scrolls by itself, so the page's width says nothing about it.
  expect(await dialog(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  expect(await stored(request), "the preview saves nothing").toEqual([]);

  // A list without a genre: nothing is sent, and the keyboard is taken to it.
  await importButton(page).click();
  await expect(list(page, long).getByLabel("Genre")).toBeFocused();
  await expect(list(page, long).getByLabel("Genre")).toHaveAccessibleDescription("Choose a genre.");
  expect(await stored(request)).toEqual([]);
  await list(page, long).getByLabel("Genre").selectOption(HISTORY);
  await list(page, "Graphics").getByLabel("Genre").selectOption(LITERARY);

  await expect(importButton(page)).toHaveText("Import 4 books");
  await importButton(page).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByText("4 books imported, with 9 copies.")).toBeVisible();
  await expect(page.getByText("You have 9 books", { exact: true })).toBeVisible();
  await expect(page.getByText("4 different titles. Some have several copies.")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expect(books(page).getByRole("listitem").getByRole("button")).toHaveText([
    "Glass Harbour",
    "Night Ferry",
    "Paper Lantern",
    "Salt Road",
  ]);
  expect(await stored(request)).toMatchObject([
    { title: "Glass Harbour", copies: 2, subgenre_id: HISTORY },
    { title: "Night Ferry", copies: 1, subgenre_id: MANGA },
    { title: "Paper Lantern", author: "Ann Reed", copies: 5, subgenre_id: MANGA },
    { title: "Salt Road", copies: 1, subgenre_id: LITERARY },
  ]);
});

test("interrupted", async ({ page, request }) => {
  const IMPORT = /\/api\/import\?/;
  const sent: string[] = [];
  page.on("request", (one) => {
    if (IMPORT.test(one.url())) sent.push(new URL(one.url()).searchParams.get("import_id")!);
  });
  const file = (...titles: string[]) => workbook({ SHELF: { Manga: titles.map((title) => [title, null, null, 2]) } });
  await signIn(page);
  await page.goto("/catalog");

  // A double tap.
  await page.route(IMPORT, async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  await choose(page, file("Paper Lantern", "Night Ferry"));
  await importButton(page).dblclick();
  await expect(page.getByText("2 books imported, with 4 copies.")).toBeVisible();
  expect(sent).toHaveLength(1);

  // The books are saved, but the answer is lost. The second try is the same import.
  await page.unroute(IMPORT);
  allowConsole(page, /net::ERR_FAILED/);
  await page.route(
    IMPORT,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await choose(page, file("Salt Road", "Glass Harbour"));
  await importButton(page).click();
  await expect(alerts(page)).toContainText("There is no connection.");
  await expect(dialog(page).getByLabel("Genre")).toBeDisabled();
  await expect(dialog(page)).toContainText("The books may be imported already. Trying again never imports them twice.");
  await expect(dialog(page)).not.toContainText("Nothing is saved yet.");
  // The Catalog behind the dialog has them.
  await expect(page.getByText("You have 8 books", { exact: true })).toBeVisible();
  // A refusal says nothing about the first try.
  await failApi(page, "**/api/import?*", "unauthenticated", { times: 2 });
  await dialog(page).getByRole("button", { name: "Try again" }).click();
  await expect(alerts(page)).toContainText("You are signed out.");
  await expect(dialog(page).getByLabel("Genre")).toBeDisabled();
  await importButton(page).click();
  await expect(page.getByText("2 books imported, with 4 copies.")).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  expect(sent).toHaveLength(5);
  expect(new Set(sent.slice(1)).size).toBe(1);

  // A reload while the books are saved, before the answer is here.
  let saved!: () => void;
  const arrived = new Promise<void>((done) => (saved = done));
  await page.route(IMPORT, async (route) => {
    await route.fetch();
    saved(); // Never answered.
  });
  const third = file("Copper Kite", "Winter Orchard");
  await choose(page, third);
  await importButton(page).click();
  await arrived;
  await page.reload();
  await expect(page.getByText("You have 12 books")).toBeVisible();
  await choose(page, third);
  await expect(status(page)).toHaveText([
    "There is no new book in this file.",
    "2 books already in the Catalog. Nothing changes there.",
  ]);
  await expect(importButton(page)).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "Choose another file" })).toBeVisible();
  expect((await stored(request)).map((book: { copies: number }) => book.copies)).toEqual([2, 2, 2, 2, 2, 2]);
});

/** Every kind but the strange signs, in two lists. */
const shelf = (): Tabs => ({
  SHELF: {
    Manga: [
      ["PAPER LANTERN", "Ann Reed"],
      [null, "Nobody"],
      ["Night Ferry"],
      ["Glass Harbour", "Ann Reed", "North Press", 2],
      ["Glass Harbour", "Ann Reed", null, 1],
      ["Salt Road", "Bo Lind", null, 2],
      ["Salt Road", "Bo Lind", null, 3],
      ["Winter Orchard", "Bo Lind", null, "a few"],
      ...[1, 2, 3, 4, 5, 6].map((n) => [`Copper Kite ${n}`, n % 2 ? "Cy Marsh" : "Di Vale"]),
    ],
    Unknown: [...["One Oak", "Two Elms", "Three Firs"], ...["One Oak", "Two Elms", "Three Firs"]].map((title) => [
      title,
      "Eve Stone",
    ]),
  },
});

testBoth("check", async ({ page, request }) => {
  await signIn(page);
  await page.goto("/catalog");
  await choose(page, workbook(shelf()));
  await expect(dialog(page).getByRole("heading", { name: "Check these first" })).toBeVisible();
  await expect(dialog(page).locator("summary")).toHaveText([
    "No title 1 to check",
    "Copies not clear 1 to check",
    "Pasted twice 1 to check",
    "Mixed-up series 1 to check",
    "Nearly the same book 1 to check",
    "Repeated books 1 to check",
    "Capital letters 1 to check",
    "No author 1 to check",
  ]);
  await list(page, "Unknown").getByLabel("Genre").selectOption(HISTORY);

  // Each group says what was found, why it matters, and what its own buttons do.
  const capitals = await flagged(page, "Capital letters");
  await expect(capitals).toContainText("What was found:");
  await expect(capitals).toContainText("Why it matters:");
  await expect(capitals.locator("dt")).toHaveText([
    "Use suggestion",
    "Keep as it is",
    "Edit",
    "Do not import",
    "If you skip this",
  ]);
  // A suggestion says what it does before it is used.
  await expect(row(capitals, "PAPER LANTERN")).toContainText("Suggestion: Title becomes “Paper Lantern”.");
  await press(capitals, "Use suggestion");
  await expect(row(capitals, "Paper Lantern")).toContainText("Changed. Title was “PAPER LANTERN”.");
  await expect(capitals.getByRole("button", { name: "Undo" })).toBeFocused();
  await expect(capitals.locator("summary")).toHaveText("Capital letters Done");
  await press(capitals, "Undo");
  await expect(row(capitals, "PAPER LANTERN")).toContainText("Suggestion");
  await expect(importButton(page)).toBeVisible();
  await press(capitals, "Use suggestion");
  await expect(importButton(page)).toHaveCount(0);
  await expect(dialog(page)).toContainText("You have changed 1 row. Check again to see the result.");

  // Typing, with a mistake first.
  const unknown = await flagged(page, "No author");
  await press(unknown, "Edit");
  await expect(unknown.getByLabel("Author")).toBeFocused();
  await unknown.getByLabel("Author").fill("  Fay   Green ");
  await unknown.getByLabel("Copies").fill("0");
  await press(unknown, "Done");
  await expect(unknown.getByLabel("Copies")).toBeFocused();
  await expect(unknown.getByLabel("Copies")).toHaveAccessibleDescription("Type a whole number from 1 to 1,000,000.");
  await unknown.getByLabel("Copies").fill("4");
  await unknown.getByLabel("Copies").press("Enter");
  await expect(row(unknown, "Night Ferry")).toContainText("Changed. Author was empty. Copies were 1.");
  await expect(unknown.getByRole("button", { name: "Edit" })).toBeFocused();
  // Escape closes the fields, not the dialog.
  await press(unknown, "Edit");
  await unknown.getByLabel("Title").press("Escape");
  await expect(row(unknown, "Night Ferry")).toContainText("Fay Green");
  // What is typed but not used yet is not lost without a word.
  await press(unknown, "Edit");
  await unknown.getByLabel("Title").fill("Something else");
  await press(dialog(page), "Check again");
  await expect(alerts(page)).toHaveText("Press Done or Cancel first.");
  await expect(unknown.getByLabel("Title")).toBeFocused();
  await press(unknown, "Cancel");
  await expect(alerts(page)).toHaveCount(0);

  const untitled = await flagged(page, "No title");
  await expect(untitled.getByRole("button", { name: "Keep as it is" })).toHaveCount(0);
  await press(untitled, "Do not import");
  await expect(row(untitled, "No title")).toContainText("Not imported.");

  const pasted = await flagged(page, "Pasted twice");
  await expect(pasted).toContainText("Rows 6 to 8 repeat rows 3 to 5.");
  await press(pasted, "Do not import the repeats");

  const series = await flagged(page, "Mixed-up series");
  await press(series, "Use for all 6 rows");
  await expect(series.getByLabel("Author of the whole series")).toHaveAccessibleDescription(
    "Type an author or a publisher.",
  );
  await press(series, "Cy Marsh (3 rows)");
  await expect(series.getByLabel("Author of the whole series")).toHaveValue("Cy Marsh");
  await series.getByLabel("Publisher").fill("North Press");
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
  expect(await dialog(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  await press(series, "Use for all 6 rows");
  await expect(series).toContainText("Used for the whole series.");
  const last = series.getByRole("group", { name: /^Copper Kite 6/ });
  await press(last, "Edit");
  await last.getByLabel("Title").fill("Copper Kite Six");
  await press(last, "Done");

  const alike = await flagged(page, "Nearly the same book");
  await expect(alike).toContainText("Suggestion: Publisher becomes “North Press”.");
  await press(alike, "Make one book");
  const repeated = await flagged(page, "Repeated books");
  await expect(repeated).toContainText("One book with 5 copies.");
  await press(repeated, "Add them up");
  await expect(dialog(page).locator("summary", { hasText: "to check" })).toHaveText(/Copies not clear/);

  await press(dialog(page), "Check again");
  await expect(importButton(page)).toHaveText("Import 13 books");
  // Glass Harbour is now the same book twice. What was called fine does not come back.
  await expect(dialog(page).locator("summary")).toHaveText([
    "Copies not clear 1 to check",
    "Repeated books 1 to check",
    "Your changes 13 rows",
  ]);
  await expect(repeated).toContainText("Glass Harbour");
  await expect(repeated).not.toContainText("Salt Road");
  await expect(status(page).filter({ hasText: "not imported, as you chose" })).toHaveText("4 rows not imported, as you chose.");
  await expect(dialog(page)).toContainText("1 row cannot be imported. You can still import the rest.");
  await expect(dialog(page)).toContainText("Not looked at yet: 1 case. It is imported as in the file.");
  await expect(dialog(page)).toContainText("You have made a choice for 13 rows so far.");
  await expect(list(page, "Unknown").getByLabel("Genre")).toHaveValue(HISTORY);
  await expectAccessible(page);
  expect(await stored(request)).toEqual([]);

  await importButton(page).click();
  await expect(page.getByText("13 books imported, with 22 copies.")).toBeVisible();
  const saved = await stored(request);
  const kite = { author: "Cy Marsh", publisher: "North Press", copies: 1, subgenre_id: MANGA };
  expect(saved).toMatchObject([
    ...[1, 2, 3, 4, 5].map((n) => ({ ...kite, title: `Copper Kite ${n}` })),
    { ...kite, title: "Copper Kite Six" },
    { title: "Glass Harbour", publisher: "North Press", copies: 3 },
    { title: "Night Ferry", author: "Fay Green", copies: 4 },
    { title: "One Oak", copies: 1, subgenre_id: HISTORY },
    { title: "Paper Lantern", author: "Ann Reed" },
    { title: "Salt Road", copies: 5 },
    { title: "Three Firs", copies: 1 },
    { title: "Two Elms", copies: 1 },
  ]);
});

testBoth("undo", async ({ page, request }) => {
  const file = workbook(shelf());
  const checkAgain = dialog(page).getByRole("button", { name: "Check again" });
  await signIn(page);
  await page.goto("/catalog");
  await choose(page, file);
  await list(page, "Unknown").getByLabel("Genre").selectOption(HISTORY);
  await press(await flagged(page, "No title"), "Do not import");
  await press(await flagged(page, "No author"), "Keep as it is");
  await press(await flagged(page, "Capital letters"), "Use suggestion");
  const series = await flagged(page, "Mixed-up series");
  await press(series, "Cy Marsh (3 rows)");
  await press(series, "Use for all 6 rows");
  await press(dialog(page), "Check again");
  await expect(importButton(page)).toBeVisible();

  // One row of the series, after the check. Nothing can be imported until the next one.
  let changes = await flagged(page, "Your changes");
  await expect(changes.locator("summary")).toHaveText("Your changes 8 rows");
  await expect(row(changes, "No title")).toContainText("Not imported.");
  const kite = row(changes, "Copper Kite 2");
  await expect(kite).toContainText("Changed. Author was “Di Vale”.");
  await press(kite, "Undo");
  await expect(kite).toContainText("As in the file again.");
  await expect(kite).toContainText("Di Vale");
  await expect(kite.getByRole("button", { name: "Keep my change" })).toBeFocused();
  await expect(checkAgain).toBeVisible();
  await expect(importButton(page)).toHaveCount(0);
  await press(kite, "Keep my change");
  await expect(importButton(page)).toBeVisible();
  await press(kite, "Undo");
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
  expect(await dialog(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);

  // The dialog is closed before the check. The same file has the rest back, and each row can still be undone.
  await press(dialog(page), "Close");
  await choose(page, file);
  changes = await flagged(page, "Your changes");
  await expect(changes.locator("summary")).toHaveText("Your changes 7 rows");
  await expect(changes.getByRole("group", { name: "Copper Kite 2" })).toHaveCount(0);

  // An import that is refused is not tried again with a change that was taken back since.
  await failApi(page, "**/api/import?*", "rate_limited", { times: 1 });
  await importButton(page).click();
  await expect(alerts(page)).toContainText("This continues by itself.");
  await press(row(changes, "No title"), "Undo");
  await expect(alerts(page)).toHaveCount(0);
  await expect(importButton(page)).toHaveCount(0);
  await checkAgain.click();
  await expect(importButton(page)).toBeVisible();
  await expect(changes.locator("summary")).toHaveText("Your changes 6 rows");
  await expect(dialog(page).locator("summary", { hasText: "No title" })).toBeVisible();

  // What was fine is shown again without a check.
  await expect(dialog(page).locator("summary", { hasText: "No author" })).toHaveCount(0);
  await expect(dialog(page)).toContainText("You kept 1 case as in the file.");
  await press(dialog(page), "Show them again");
  await expect(dialog(page).locator("summary", { hasText: "No author" })).toHaveText("No author 1 to check");
  await expect(dialog(page).getByRole("heading", { name: "Check these first" })).toBeFocused();
  await expect(dialog(page)).not.toContainText("You kept");

  await importButton(page).click();
  await expect(page.getByText(/books imported, with/)).toBeVisible();
  const saved = (await stored(request)).filter(({ title }: { title: string }) => /Kite|Lantern/.test(title));
  expect(saved.map(({ title, author }: { title: string; author: string }) => [title, author])).toEqual([
    ...[1, 2, 3, 4, 5, 6].map((n) => [`Copper Kite ${n}`, n === 2 ? "Di Vale" : "Cy Marsh"]),
    ["Paper Lantern", "Ann Reed"],
  ]);

  // Also after the import.
  await choose(page, file);
  changes = await flagged(page, "Your changes");
  await press(row(changes, "Paper Lantern"), "Undo");
  await expect(row(changes, "PAPER LANTERN")).toContainText("As in the file again.");
  await expect(checkAgain).toBeVisible();
});

testBoth("unfinished", async ({ page, request }) => {
  const file = workbook({
    SHELF: { Manga: [["NIGHT FERRY"], ["SALT ROAD"], ["PAPER LANTERN", "Ann Reed"]], Unknown: [[null, "Nobody"]] },
  });
  await signIn(page);
  await page.goto("/catalog");
  await choose(page, file);
  // Nothing in it can be imported.
  await expect(list(page, "Unknown")).toContainText("1 cannot be imported");
  await expect(list(page, "Unknown").getByLabel("Genre")).toHaveCount(0);

  const message = alerts(page).filter({ hasText: "Press Done or Cancel first." });
  const unknown = await flagged(page, "No author");
  const ferry = unknown.getByRole("group").first();
  const title = ferry.getByLabel("Title");
  await press(ferry, "Edit");
  await title.fill("The NIGHT Ferry");
  // In a closed group too.
  await unknown.locator("summary").click();
  await expect(title).toBeHidden();
  await importButton(page).click();
  await expect(message).toBeVisible();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("The NIGHT Ferry");
  expect(await stored(request)).toEqual([]);

  // Closing asks once.
  await title.fill("The NIGHT Ferries");
  await expect(message).toHaveCount(0);
  await press(dialog(page), "Close");
  await expect(message).toBeVisible();
  await expect(title).toBeFocused();
  await press(dialog(page), "Close");
  await expect(dialog(page)).toBeHidden();
  await choose(page, file);
  await flagged(page, "No author");
  await press(ferry, "Edit");
  await title.fill("The NIGHT Ferry");
  await page.keyboard.press("Escape");
  await expect(message).toBeVisible();
  await expect(title).toHaveValue("The NIGHT Ferry");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();

  // What was typed stays when all suggestions are used.
  await choose(page, file);
  await flagged(page, "No author");
  await press(ferry, "Edit");
  await title.fill("The NIGHT Ferry");
  await press(ferry, "Done");
  const capitals = await flagged(page, "Capital letters");
  await expect(capitals.locator("summary")).toHaveText("Capital letters 2 to check");
  await press(capitals, "Use all 2 suggestions");
  await press(dialog(page), "Check again");
  await importButton(page).click();
  await expect(page.getByText("3 books imported, with 3 copies.")).toBeVisible();
  expect((await stored(request)).map((book: { title: string }) => book.title).sort()).toEqual([
    "Paper Lantern",
    "Salt Road",
    "The NIGHT Ferry",
  ]);
});

test("many rows", async ({ page }) => {
  await signIn(page);
  await page.goto("/catalog");
  const rows = Array.from({ length: 1100 }, (_, n) => [`LAMP STORY ${String.fromCharCode(65 + (n % 26))}${n}X`]);
  await choose(page, workbook({ SHELF: { Manga: rows } }));
  const unknown = await flagged(page, "No author");
  const cards = unknown.getByRole("group");
  await expect(cards).toHaveCount(20);
  await press(unknown, "Show more (1,080 left)");
  await expect(cards).toHaveCount(40);
  await expect(cards.nth(20)).toBeFocused();

  await press(unknown, "Keep all 1,100 as they are");
  await expect(unknown.locator("summary")).toHaveText("No author Done");
  await expect(unknown.getByRole("button", { name: "Undo all" })).toBeFocused();
  await press(unknown, "Undo all");
  await expect(unknown.locator("summary")).toHaveText("No author 1,100 to check");

  const capitals = await flagged(page, "Capital letters");
  await press(capitals, "Use all 1,100 suggestions");
  await expect(dialog(page)).toContainText("You have changed 1,100 rows.");
  // Pressing stays fast.
  const start = Date.now();
  for (let n = 0; n < 5; n++) await cards.nth(n).getByRole("button", { name: "Do not import" }).click();
  expect(Date.now() - start).toBeLessThan(5000);
  await press(dialog(page), "Check again");
  await expect(importButton(page)).toHaveText("Import 1,095 books");
  await expect(unknown.locator("summary")).toHaveText("No author 1,095 to check");
  await expect(capitals).toHaveCount(0);

  const changes = await flagged(page, "Your changes");
  await expect(changes.getByRole("group")).toHaveCount(20);
  await changes.getByLabel("Search your changes").fill("lamp story z25x");
  await expect(changes.getByRole("group")).toHaveCount(1);
  await expect(changes.getByRole("group")).toContainText("Title was “LAMP STORY Z25X”.");
});

test("kept fixes", async ({ page }) => {
  const file = workbook(shelf());
  const kept = () =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("lkks-import")).length);
  await signIn(page);
  await page.goto("/catalog");
  await choose(page, file);
  await press(await flagged(page, "No title"), "Do not import");
  await press(await flagged(page, "No author"), "Keep as it is");
  await list(page, "Unknown").getByLabel("Genre").selectOption(HISTORY);

  await page.reload();
  await choose(page, file);
  const back = dialog(page).getByText("What you did with this file last time is back.");
  await expect(back).toBeVisible();
  await expect(status(page).last()).toHaveText("1 row not imported, as you chose.");
  await expect(dialog(page).locator("summary", { hasText: /No title|No author/ })).toHaveCount(0);
  await expect(list(page, "Unknown").getByLabel("Genre")).toHaveValue(HISTORY);
  expect(await kept()).toBe(1);

  // Another file knows nothing of it, and does not replace it.
  await press(dialog(page), "Close");
  await choose(page, workbook({ SHELF: { Manga: [["Night Ferry", "Ann Reed"]] } }));
  await expect(importButton(page)).toHaveText("Import 1 book");
  await expect(back).toHaveCount(0);
  await press(dialog(page), "Close");

  // Importing it keeps them too, for after a removal.
  await choose(page, file);
  await importButton(page).click();
  await expect(page.getByText(/books imported, with/)).toBeVisible();
  await choose(page, file);
  await expect(back).toBeVisible();

  await press(dialog(page), "Start over");
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await press(dialog(page), "Cancel");
  await expect(back).toBeVisible();
  await press(dialog(page), "Start over");
  await press(dialog(page), "Forget it");
  await expect(back).toHaveCount(0);
  await expect(dialog(page).locator("summary", { hasText: "No title" })).toBeVisible();
  expect(await kept()).toBe(0);

  await press(await flagged(page, "No title"), "Do not import");
  await expect.poll(kept).toBe(1);
  await press(dialog(page), "Close");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  expect(await kept()).toBe(0);
});

testBoth("remove", async ({ page, request }) => {
  const IMPORTS = `${BACKEND}/api/import`;
  for (const rows of [
    [["Paper Lantern", null, null, 2], ["Night Ferry"], ["Salt Road", null, null, 3]],
    [["Salt Road"], ["Winter Orchard"]],
  ]) {
    const data = Buffer.concat([Buffer.from('{"fixes":[]}\n'), workbook({ SHELF: { Manga: rows } })]);
    const query = `import_id=${crypto.randomUUID()}&subgenre_id=${MANGA}`;
    const headers = { ...OWNER, "Content-Type": "application/octet-stream" };
    expect((await request.post(`${IMPORTS}?${query}`, { headers, data })).ok()).toBe(true);
  }
  const [ferry, lantern] = await stored(request);
  // One was edited since, and one was scanned.
  const edit = { headers: OWNER, data: { author: "Ann Reed" } };
  expect((await request.patch(`${BACKEND}/api/books/${ferry.id}`, edit)).ok()).toBe(true);
  const { title, author, publisher, subgenre_id } = lantern;
  const item = { receipt: crypto.randomUUID(), title, author, publisher, subgenre_id, copies: 1, photo: false };
  const save = { request_id: crypto.randomUUID(), items: [{ ...item, duplicate_action: "add_copy" }] };
  expect((await request.post(`${BACKEND}/api/books/save`, { headers: OWNER, data: save })).ok()).toBe(true);

  await signIn(page);
  await page.goto("/catalog");
  await expect(page.getByText("You have 8 books", { exact: true })).toBeVisible();
  await open(page);
  const earlier = dialog(page).getByRole("region", { name: "Earlier imports" });
  await expect(earlier.getByRole("listitem")).toContainText(["1 book with 1 copy", "3 books with 7 copies"]);
  await expectAccessible(page);

  // With the keyboard: there, back, and there again.
  const remove = earlier.getByRole("button", { name: /^Remove the import of / }).last();
  await remove.focus();
  await page.keyboard.press("Enter");
  const question = dialog(page).getByRole("heading", { name: /^Remove the import of .*\?$/ });
  await expect(question).toBeFocused();
  await expect(dialog(page)).toContainText("2 books will be removed from your Catalog.");
  const warning = dialog(page).getByText("You imported another file after this one.");
  await expect(warning).toBeVisible();
  await expect(dialog(page).getByRole("listitem")).toHaveText([
    "Books that were in the Catalog before stay as they are.",
    "1 book scanned since then stays as it is, with its photos and all its copies.",
    "Changes you made to 1 book since the import are lost.",
    "You can import the file again afterwards.",
  ]);
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toBeFocused();

  // It is removed, but the answer is lost. The second try gives the same one.
  allowConsole(page, /net::ERR_FAILED/);
  await page.route(
    "**/api/import/*",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await press(dialog(page), "Remove 2 books");
  await expect(alerts(page)).toContainText("There is no connection.");
  await expect(dialog(page)).toContainText("Trying again is safe.");
  await press(dialog(page), "Try again");
  await expect(dialog(page).getByRole("status")).toContainText(/^2 books removed, with 4 copies\. 1 book scanned/);
  await expect(dialog(page).getByRole("button", { name: "Choose Excel file" })).toBeFocused();
  // The newest import has no warning. Without any, the list is gone.
  await expect(earlier.getByRole("listitem")).toHaveCount(1);
  await remove.click();
  await expect(question).toBeFocused();
  await expect(warning).toHaveCount(0);
  await press(dialog(page), "Remove 1 book");
  await expect(dialog(page).getByRole("status")).toContainText("1 book removed, with 1 copy.");
  await expect(dialog(page)).not.toContainText("Earlier imports");
  await press(dialog(page), "Close");
  await expect(books(page).getByRole("listitem").getByRole("button")).toHaveText(["Paper Lantern"]);
  expect(await stored(request)).toMatchObject([{ title: "Paper Lantern", copies: 3 }]);
});

test("earlier imports that cannot be loaded do not stop an import", async ({ page }) => {
  await failApi(page, "**/api/import", "database_unavailable", { times: 1 });
  await signIn(page);
  await page.goto("/catalog");
  await open(page);
  await expect(dialog(page)).toContainText("The earlier imports could not be loaded. You can still import a file.");
  await press(dialog(page), "Try again");
  await expect(alerts(page)).toHaveCount(0);
  await press(dialog(page), "Close");
  await choose(page, workbook({ SHELF: { Manga: [["Night Ferry", "Ann Reed"]] } }));
  await importButton(page).click();
  await expect(page.getByText("1 book imported, with 1 copy.")).toBeVisible();
});
