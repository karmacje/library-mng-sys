import type { APIRequestContext, Page, Route } from "@playwright/test";

import { type Batch, newBatch, newRow, type Row } from "../../lib/batch";
import { alerts, allowConsole, expect, failApi, OWNER, seedBatch, signIn, test } from "./helpers";

const FANTASY = "00000000-0000-4000-8000-000000000021";
const MANGA = "00000000-0000-4000-8000-000000000024";
const SAVE = "**/api/books/save";

const good = (values: Partial<Row>) => newRow({ read: "ok", subgenreId: MANGA, sorted: true, ...values });
const row = (page: Page, n: number) => page.getByRole("group", { name: `Row ${n}`, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function open(page: Page, rows: Row[], phase: Batch["phase"] = "review") {
  await signIn(page);
  await seedBatch(page, { ...newBatch(), phase, rows });
  await page.goto("/scan");
  await expect(row(page, 1)).toBeVisible();
}

const catalog = async (request: APIRequestContext): Promise<[string, number][]> =>
  (await (await request.get("/api/books", { headers: OWNER })).json()).items.map(
    (book: { title: string; copies: number }) => [book.title, book.copies],
  );

async function addBook(request: APIRequestContext, title: string, copies: number, subgenre = FANTASY) {
  const item = { receipt: crypto.randomUUID(), title, author: "", publisher: "", subgenre_id: subgenre, copies };
  const data = { request_id: crypto.randomUUID(), items: [{ ...item, duplicate_action: null }] };
  expect((await request.post("/api/books/save", { headers: OWNER, data })).ok()).toBe(true);
}

/** The items of every save request of the page. */
function saves(page: Page) {
  const sent: object[][] = [];
  page.on("request", (one) => void (one.url().endsWith("/api/books/save") && sent.push(one.postDataJSON().items)));
  return sent;
}

/** What the browser keeps: the rows of both batches, and the number of photos. */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ rows: number; covers: number; phases: string[] }>((resolve, reject) => {
        const opening = indexedDB.open("lkks");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const tx = opening.result.transaction(["batches", "covers"]);
          const batches = tx.objectStore("batches").getAll();
          const covers = tx.objectStore("covers").count();
          tx.oncomplete = () => {
            resolve({
              rows: batches.result.flatMap((batch) => batch.rows).length,
              covers: covers.result,
              phases: batches.result.map((batch) => batch.phase),
            });
            opening.result.close();
          };
        };
      }),
  );

/** The server does its work, and the reply never arrives. */
const loseReply = async (route: Route) => {
  await route.fetch();
  await route.abort("connectionreset");
};

test("save", async ({ page, request }) => {
  await addBook(request, "Emma", 2);
  await open(page, [
    good({ title: "Dune", author: "Herbert", copies: 3 }),
    good({ title: "Akira" }),
    good({ title: "Left out" }),
  ]);
  // The photo of a removed row goes too.
  await row(page, 3).getByRole("button", { name: "Remove" }).click();
  expect(await kept(page)).toMatchObject({ covers: 3 });
  const sent = saves(page);
  await button(page, "Save").dblclick();
  await expect(page.getByText("2 books added.")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(await catalog(request)).toEqual([
    ["Akira", 1],
    ["Dune", 3],
    ["Emma", 2],
  ]);
  await expect(row(page, 1)).toHaveCount(0);
  await expect.poll(() => kept(page)).toMatchObject({ rows: 0, covers: 0 });
  await page.reload();
  await expect(row(page, 1)).toHaveCount(0);
});

test("lost reply", async ({ page, request }) => {
  await addBook(request, "Emma", 2);
  await open(page, [good({ title: "Dune", copies: 3 }), good({ title: "dune", copies: 2, action: "add_copy" })]);
  allowConsole(page, /ERR_CONNECTION_RESET/);
  await page.route(SAVE, loseReply, { times: 1 });
  const sent = saves(page);
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("the rows are locked");
  expect(await catalog(request)).toContainEqual(["Dune", 5]); // saved, but the page does not know

  for (const label of ["Title", "Author", "Publisher", "Genre", "Sub-genre", "Copies"]) {
    await expect(row(page, 1).getByLabel(label, { exact: true })).toBeDisabled();
  }
  await expect(row(page, 2).getByRole("button", { name: "Skip" })).toBeDisabled();
  for (const name of ["Save", "Re-sort", "Retake", "Remove", "Discard batch"]) {
    await expect(button(page, name)).toHaveCount(0);
  }

  await button(page, "Try again").click();
  await expect(page.getByText("2 books were saved earlier.")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(await catalog(request)).toEqual([
    ["Dune", 5],
    ["Emma", 2],
  ]);
  await expect.poll(() => kept(page)).toMatchObject({ rows: 0, covers: 0 });
});

test("reload during a save", async ({ page, request }) => {
  await open(page, [good({ title: "Dune", copies: 2 })]);
  const sent = saves(page);
  let arrived = () => {};
  const done = new Promise<void>((resolve) => (arrived = resolve));
  // The server saves, and the page is reloaded before it hears of it.
  await page.route(SAVE, async (route) => void (await route.fetch(), arrived()), { times: 1 });
  await button(page, "Save").click();
  await expect(button(page, "Saving…")).toBeDisabled();
  await done;
  await page.reload();

  await expect(alerts(page)).toContainText("The save was interrupted.");
  await expect(row(page, 1).getByLabel("Title")).toBeDisabled();
  await expect(button(page, "Discard batch")).toHaveCount(0);
  expect(await kept(page)).toMatchObject({ phases: ["saving"], covers: 1 });
  await button(page, "Try again").click();
  await expect(page.getByText("1 book was saved earlier.")).toBeVisible();
  expect(sent[1]).toEqual(sent[0]);
  expect(await catalog(request)).toEqual([["Dune", 2]]);
});

test("new duplicate", async ({ page, request }) => {
  await open(page, [good({ title: "Akira" }), good({ title: "Emma", copies: 3 })]);
  await addBook(request, "Emma", 2); // meanwhile
  allowConsole(page, /status of 409/);
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("Nothing was saved: 1 book is already in the Catalog.");
  await expect(row(page, 2)).toContainText("Already in the Catalog, 2 copies");
  await expect(row(page, 2)).toBeFocused();
  await expect(row(page, 2).getByLabel("Genre", { exact: true })).toBeDisabled();
  await expect(row(page, 2).getByLabel("Sub-genre")).toContainText("Speculative Fiction");
  await expect(row(page, 1).getByLabel("Title")).toBeEnabled();
  expect(await catalog(request)).toEqual([["Emma", 2]]); // not even the good row
  await page.reload();
  await expect(row(page, 2)).toContainText("Already in the Catalog");
  await row(page, 2).getByRole("button", { name: "Add copy" }).click();
  await button(page, "Save").click();
  await expect(page.getByText("1 book added, 3 copies added.")).toBeVisible();
  expect(await catalog(request)).toEqual([
    ["Akira", 1],
    ["Emma", 5],
  ]);
});

test("a refused save is said on another screen too", async ({ page, request }) => {
  await open(page, [good({ title: "Emma" }), good({ title: "Left out" })]);
  await addBook(request, "Emma", 2);
  allowConsole(page, /status of 409/);
  await page.route(SAVE, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  // Leaving ends Undo, so the photo of the removed row goes at once.
  await row(page, 2).getByRole("button", { name: "Remove" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect.poll(() => kept(page)).toMatchObject({ rows: 1, covers: 1 });
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await button(page, "Save").click();
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect(alerts(page)).toContainText("Nothing was saved: 1 book is already in the Catalog.");
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await expect(row(page, 1)).toContainText("Already in the Catalog, 2 copies");
});

test("missing genre", async ({ page, request }) => {
  await open(page, [good({ title: "Akira" }), good({ title: "Dune", subgenreId: FANTASY })]);
  await expect(row(page, 1).getByLabel("Sub-genre")).toHaveValue(MANGA);
  const data = { action: "delete_subgenre", id: MANGA };
  expect((await request.post("/api/taxonomy", { headers: OWNER, data })).ok()).toBe(true);
  allowConsole(page, /status of 404/);
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("Nothing was saved: a genre was deleted meanwhile.");
  await expect(alerts(page)).toContainText("Row 1 has no sub-genre.");
  await expect(row(page, 1)).toBeFocused();
  await expect(row(page, 1).getByLabel("Genre", { exact: true })).toHaveValue("");
  await expect(row(page, 1)).toContainText("Choose a genre");
  await expect(row(page, 2).getByLabel("Sub-genre")).toHaveValue(FANTASY);
  expect(await catalog(request)).toEqual([]);

  await row(page, 1).getByLabel("Genre", { exact: true }).selectOption({ label: "Fiction" });
  await expect(row(page, 1).getByLabel("Sub-genre").getByRole("option", { name: "Manga" })).toHaveCount(0);
  await row(page, 1).getByLabel("Sub-genre").selectOption({ label: "Graphics" });
  await button(page, "Save").click();
  await expect(page.getByText("2 books added.")).toBeVisible();
});

test("refusals that are clear unlock the rows", async ({ page, request }) => {
  await open(page, [good({ title: "Dune" })]);
  const title = row(page, 1).getByLabel("Title");
  await failApi(page, SAVE, "rate_limited", { times: 1 });
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("Try again in 1 minute");
  await expect(title).toBeEnabled();

  await failApi(page, SAVE, "unauthenticated", { times: 2 });
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("You are signed out.");
  await expect(title).toBeEnabled();

  await button(page, "Close message").click();

  // Without a connection nobody knows: the rows stay locked until a clear answer.
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  await page.route(SAVE, (route) => route.abort("internetdisconnected"), { times: 1 });
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("There is no connection.");
  await expect(title).toBeDisabled();
  await failApi(page, SAVE, "rate_limited", { times: 1 });
  await button(page, "Try again").click();
  await expect(alerts(page)).toContainText("rows are locked");
  await expect(title).toBeDisabled();
  await button(page, "Try again").click();
  await expect(page.getByText("1 book added.")).toBeVisible();
  expect(await catalog(request)).toEqual([["Dune", 1]]);
});

test("all rows skipped sends nothing, and the next batch takes the place", async ({ page, request }) => {
  await addBook(request, "Emma", 2);
  await signIn(page);
  const match = (await (await request.get("/api/books", { headers: OWNER })).json()).items[0];
  await seedBatch(page, { ...newBatch(), rows: [newRow({ title: "Waiting" })] }, [], "next");
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [good({ title: "Emma", match })] });
  await page.goto("/scan");
  await row(page, 1).getByRole("button", { name: "Skip" }).click();
  const sent = saves(page);
  await button(page, "Save").dblclick();
  await expect(page.getByRole("dialog")).toContainText("Every row is skipped");
  await page.getByRole("dialog").getByRole("button", { name: "Discard", exact: true }).dblclick();
  await expect(page.getByText("The batch was discarded.")).toBeVisible();
  await expect.poll(() => kept(page)).toMatchObject({ rows: 1, covers: 1, phases: ["collecting"] });
  expect(sent).toEqual([]);
});

/** On a phone, a cover of the next batch comes up under the finger as soon as the save is done. */
test("a double tap on Save keeps every cover of the next batch", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const waiting = Array.from({ length: 30 }, (_, n) => newRow({ title: `Waiting ${n}` }));
  await seedBatch(page, { ...newBatch(), rows: waiting }, [], "next");
  await seedBatch(page, { ...newBatch(), phase: "review", rows: [good({ title: "Dune" })] });
  await page.goto("/scan");
  await expect(row(page, 1)).toBeVisible();
  const save = (await button(page, "Save").boundingBox())!;
  const tap = () => page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
  await tap();
  await page.waitForTimeout(250); // a slow double tap
  await tap();
  await expect(page.getByText("1 book added.")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await kept(page)).toMatchObject({ rows: 30, covers: 30 });
});

test("a 409 for a Book in a sub-genre that is new to this page keeps the match", async ({ page, request }) => {
  await open(page, [good({ title: "Emma" })]);
  await expect(row(page, 1).getByLabel("Sub-genre")).toHaveValue(MANGA);
  // Meanwhile, elsewhere: a new sub-genre, and this book in it.
  const data = { action: "add_subgenre", genre_id: "00000000-0000-4000-8000-000000000020", name: "Westerns" };
  const added = await request.post("/api/taxonomy", { headers: OWNER, data });
  expect(added.ok()).toBe(true);
  const places: { id: string; name: string }[] = (await added.json()).genres.flatMap(
    (genre: { subgenres: object[] }) => genre.subgenres,
  );
  const fresh = places.find((place) => place.name === "Westerns")!.id;
  await addBook(request, "Emma", 2, fresh);

  allowConsole(page, /status of 409/);
  await button(page, "Save").click();
  await expect(alerts(page)).toContainText("1 book is already in the Catalog");
  await expect(row(page, 1)).toContainText("Already in the Catalog, 2 copies");
  await expect(row(page, 1).getByLabel("Sub-genre")).toContainText("Westerns");
  await expect(row(page, 1)).not.toContainText("Choose a genre");
  await row(page, 1).getByRole("button", { name: "Add copy" }).click();
  await button(page, "Save").click();
  await expect(page.getByText("1 copy added.")).toBeVisible();
  expect(await catalog(request)).toEqual([["Emma", 3]]);
});

test("a save that ends while the Catalog is open shows its books there", async ({ page }) => {
  await open(page, [good({ title: "Dune" })]);
  let go = () => {};
  const released = new Promise<void>((resolve) => (go = resolve));
  await page.route(SAVE, async (route) => {
    await released;
    await route.continue();
  });
  await button(page, "Save").click();
  await page.getByRole("link", { name: "Catalog" }).click();
  await expect(page.getByText("No books yet.")).toBeVisible();
  go();
  await expect(page.getByRole("list", { name: "Books" })).toContainText("Dune");
  await expect(page.getByText("1 book added.")).toBeVisible();
});
