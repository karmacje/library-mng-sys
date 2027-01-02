import { readFile } from "node:fs/promises";
import type { APIRequestContext, Page } from "@playwright/test";

import type { Book } from "../../lib/types";
import {
  aiCalls,
  alerts,
  allowConsole,
  BACKEND,
  expect,
  expectNoSidewaysScroll,
  mockAuth,
  OWNER,
  type Photo,
  queueAi,
  signIn,
  test,
  testBoth,
} from "./helpers";

/** The whole app, screen after screen, as the owner uses it. Real backend: only Supabase is not there. */

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, n: number) => page.getByRole("group", { name: `Row ${n}`, exact: true });
const menu = (page: Page, name: string) => page.getByRole("navigation", { name: "Menu" }).getByRole("link", { name });
const titles = (page: Page) => page.getByRole("list", { name: "Books" }).getByRole("listitem").getByRole("button");
const finished = (page: Page) => page.getByRole("status").filter({ hasText: "The scan is finished." });

async function upload(page: Page, files: Photo[]) {
  const chooser = page.waitForEvent("filechooser");
  await button(page, "Upload").click();
  await (await chooser).setFiles(files);
  await expect(page.getByText(`${files.length}/30`)).toBeVisible();
}

/** Every Book of the owner, asked from the backend itself. */
async function library(request: APIRequestContext): Promise<Book[]> {
  const books: Book[] = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const reply = await (await request.get(`${BACKEND}/api/books?page=${page}`, { headers: OWNER })).json();
    books.push(...reply.items);
    pages = reply.pages;
  }
  return books;
}

/** What is left in the browser: batches with rows, and photos. */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ rows: number; photos: number }>((resolve, reject) => {
        const opening = indexedDB.open("lkks");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const tx = opening.result.transaction(["batches", "covers"]);
          const batches = tx.objectStore("batches").getAll();
          const photos = tx.objectStore("covers").count();
          tx.oncomplete = () => {
            opening.result.close();
            resolve({ rows: batches.result.flatMap((batch) => batch.rows).length, photos: photos.result });
          };
        };
      }),
  );

testBoth("owner", async ({ page, request, photo }) => {
  test.setTimeout(240_000);
  await mockAuth(page);

  await test.step("sign in", async () => {
    await page.goto("/");
    await button(page, "Sign in").click();
    const form = page.getByRole("dialog", { name: "Sign in" });
    await form.getByLabel("Email").fill("owner@example.test");
    await form.getByLabel("Password").fill("right password");
    await form.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/scan");
  });

  await test.step("add covers and scan", async () => {
    await upload(page, [await photo({ text: "One" }), await photo({ text: "Two" }), await photo({ text: "Three" })]);
    const dune = { title: "Dune", author: "Frank Herbert", publisher: "Ace" };
    const doubtful = { title: "Emna", author: "Jane Austen", publisher: "", confidence: 0.5 };
    await queueAi(request, { rows: [dune, { ...doubtful, field_confidence: { title: 0.3, author: 0.9 } }, dune] });
    await button(page, "Scan").click();
    await expect(finished(page)).toBeAttached();
    await expect(row(page, 1).getByLabel("Title")).toHaveValue("Dune");
    await expectNoSidewaysScroll(page);
  });

  await test.step("fix the doubtful row", async () => {
    await expect(row(page, 2)).toContainText("Check the title");
    await row(page, 2).getByLabel("Title").fill("Emma");
    await expect(row(page, 2)).not.toContainText("Check the title");
  });

  await test.step("decide the duplicate and save", async () => {
    await expect(row(page, 3)).toContainText("Same as row 1");
    await button(page, "Save").click();
    await expect(alerts(page)).toContainText("Row 3 is a duplicate: choose Add copy or Skip.");
    expect(await library(request)).toEqual([]);
    await row(page, 3).getByRole("button", { name: "Add copy" }).click();
    await button(page, "Save").click();
    await expect(page.getByText("2 books added, 1 copy added.")).toBeVisible();
    expect(await kept(page)).toEqual({ rows: 0, photos: 0 });
  });

  await test.step("find and edit the book", async () => {
    await menu(page, "Catalog").click();
    await expect(titles(page)).toHaveText(["Dune", "Emma"]);
    await page.getByRole("searchbox", { name: "Search" }).fill("austen");
    await expect(titles(page)).toHaveText(["Emma"]);
    await titles(page).click();
    const editor = page.getByRole("dialog", { name: "Edit book" });
    await editor.getByLabel("Publisher").fill("John Murray");
    await editor.getByLabel("Copies").fill("4");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Your changes are saved.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Books" })).toContainText("John Murray");
    await expectNoSidewaysScroll(page);
  });

  const [{ genre, subgenre }] = await library(request);
  await test.step("rename its genre", async () => {
    await menu(page, "Genres").click();
    await button(page, `Rename ${genre}`).click();
    const name = page.getByRole("textbox", { name: "New name of the genre" });
    await name.fill("True stories");
    await name.press("Enter");
    await expect(button(page, "Rename True stories")).toBeVisible();
    await menu(page, "Catalog").click();
    await expect(titles(page)).toHaveText(["Dune", "Emma"]);
    await button(page, "True stories").click();
    await expect(page.getByText("6 books found")).toBeVisible();
    await expect(page.getByRole("list", { name: "Books" })).toContainText("True stories");
  });

  await test.step("export", async () => {
    const download = page.waitForEvent("download");
    await button(page, "Export CSV").click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("catalog.csv");
    expect(await readFile(await file.path(), "utf8")).toBe(
      '\uFEFF"title","author","publisher","copies","genre","sub_genre"\r\n' +
        `"Dune","Frank Herbert","Ace","2","True stories","${subgenre}"\r\n` +
        `"Emma","Jane Austen","John Murray","4","True stories","${subgenre}"\r\n`,
    );
  });

  await test.step("sign out", async () => {
    await button(page, "Sign out").click();
    await expect(page).toHaveURL("/");
    await expect(button(page, "Sign in")).toBeVisible();
    await page.goto("/catalog");
    await expect(button(page, "Sign in")).toBeVisible();
    await expect(page.getByText("Emma")).toHaveCount(0);
  });
});

test("full batch", async ({ page, request, photo }) => {
  test.setTimeout(300_000);
  const book = (n: number) => ({
    title: `Book ${String(n).padStart(2, "0")}`,
    author: `Author ${n}`,
    publisher: `Publisher ${n}`,
  });
  const expected = Array.from({ length: 30 }, (_, at) => ({ ...book(at + 1), copies: 1 }));
  const groups = [0, 6, 12, 18, 24].map((from) => ({ rows: expected.slice(from, from + 6).map((_, n) => book(from + n + 1)) }));

  await signIn(page);
  await page.goto("/scan");
  const photos: Photo[] = [];
  for (const { title } of expected) photos.push(await photo({ width: 300, height: 400, text: title }));
  await upload(page, photos);

  await test.step("a reload in the middle of the scan", async () => {
    await queueAi(request, groups[0], groups[1], { ...groups[2], delay_ms: 2000 }, groups[3], groups[4]);
    await button(page, "Scan").click();
    await expect.poll(() => aiCalls(request)).toBe(3);
    // The backend may still be busy with the third group: then it says so, and the page waits.
    allowConsole(page, /status of 429/);
    await page.reload();
    await expect(page.getByText(/^The scan was interrupted\. \d+ covers are not read yet\.$/)).toBeVisible();
    await button(page, "Continue scan").click();
    await expect(finished(page)).toBeAttached();
    expect(await aiCalls(request), "five groups and the sorting, none of them twice").toBe(6);
    for (const [at, { title }] of expected.entries()) {
      await expect(row(page, at + 1).getByLabel("Title")).toHaveValue(title);
    }
  });

  await test.step("edits, and a reload in the middle of them", async () => {
    await row(page, 5).getByLabel("Title").fill("Book 05, corrected 📚");
    await row(page, 9).getByLabel("Copies").fill("3");
    await page.reload();
    await expect(row(page, 5).getByLabel("Title")).toHaveValue("Book 05, corrected 📚");
    await expect(row(page, 9).getByLabel("Copies")).toHaveValue("3");
    await row(page, 30).getByLabel("Publisher").fill("");
    Object.assign(expected[4], { title: "Book 05, corrected 📚" });
    Object.assign(expected[8], { copies: 3 });
    Object.assign(expected[29], { publisher: "" });
  });

  await test.step("save", async () => {
    await expect(button(page, "30 books")).toBeVisible();
    await button(page, "Save").dblclick();
    await expect(page.getByText("30 books added.")).toBeVisible();
    const books = (await library(request)).map(({ title, author, publisher, copies }) => ({ title, author, publisher, copies }));
    expect(books).toEqual(expected);
    expect(await kept(page)).toEqual({ rows: 0, photos: 0 });
    await page.reload();
    await expect(page.getByText("0/30")).toBeVisible();
  });
});
