import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";

import {
  alerts,
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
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
/** One list of the preview. */
const list = (page: Page, name: string) => dialog(page).getByRole("group", { name, exact: true });
const books = (page: Page) => page.getByRole("list", { name: "Books" });
const stored = async (request: APIRequestContext) =>
  (await (await request.get(`${BACKEND}/api/books`, { headers: OWNER })).json()).items;

async function choose(page: Page, buffer: Buffer) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import", exact: true }).click();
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

  const status = dialog(page).getByRole("status");
  await expect(dialog(page).getByText("Nothing is saved yet.", { exact: true })).toBeVisible();
  await expect(status.locator("p")).toHaveText([
    "4 new books, with 9 copies.",
    "1 row repeats a book of this file. Its copies are added up.",
    "1 row cannot be imported.",
  ]);
  await expect(list(page, "Manga")).toContainText("4 rows: 2 new, 1 repeated, 1 cannot be imported");
  await expect(list(page, "Manga").getByLabel("Genre")).toHaveValue(MANGA);
  await expect(list(page, long).getByLabel("Genre")).toHaveValue("");
  await dialog(page).getByText("What cannot be imported").click();
  await expect(dialog(page).getByRole("listitem")).toHaveText("Tab SHELF ONE, Manga, row 6: The title is missing.");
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
  await dialog(page).getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("2 books imported, with 4 copies.")).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  expect(sent).toHaveLength(3);
  expect(sent[2]).toBe(sent[1]);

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
  await expect(dialog(page).getByRole("status").locator("p")).toHaveText([
    "There is no new book in this file.",
    "2 books already in the Catalog. Nothing changes there.",
  ]);
  await expect(importButton(page)).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "Choose another file" })).toBeVisible();
  expect((await stored(request)).map((book: { copies: number }) => book.copies)).toEqual([2, 2, 2, 2, 2, 2]);
});
