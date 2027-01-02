import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { APIRequestContext, Locator, Page, Request } from "@playwright/test";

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
  test,
  testBoth,
} from "./helpers";

const FICTION = "00000000-0000-4000-8000-000000000020";
const LITERARY = "00000000-0000-4000-8000-000000000022";
const MANGA = "00000000-0000-4000-8000-000000000024";
const HISTORY = "00000000-0000-4000-8000-000000000011";
const UNKNOWN = "00000000-0000-4000-8000-00000000ffff";
/** One Book, as the edit and delete requests ask for it. */
const ONE_BOOK = "**/api/books/*";

const row = (title: string, extra: object = {}) => ({
  receipt: randomUUID(),
  title,
  author: "",
  publisher: "",
  subgenre_id: MANGA,
  copies: 1,
  ...extra,
});
const many = (count: number) => Array.from({ length: count }, (_, i) => row(`Book ${String(i).padStart(2, "0")}`));

/** Puts books straight into the backend, and gives their IDs. */
async function save(request: APIRequestContext, ...items: ReturnType<typeof row>[]): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; from < items.length; from += 30) {
    const data = { request_id: randomUUID(), items: items.slice(from, from + 30) };
    const reply = await request.post(`${BACKEND}/api/books/save`, { headers: OWNER, data });
    expect(reply.ok(), await reply.text()).toBe(true);
    ids.push(...(await reply.json()).items.map((item: { book_id: string }) => item.book_id));
  }
  return ids;
}
const removeBook = async (request: APIRequestContext, id: string) =>
  expect((await request.delete(`${BACKEND}/api/books/${id}`, { headers: OWNER })).status()).toBe(204);
const stored = async (request: APIRequestContext) =>
  (await (await request.get(`${BACKEND}/api/books`, { headers: OWNER })).json()).items;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The real backend, but slow. */
const slow = (page: Page, url: string, ms = 800) =>
  page.route(url, async (route) => {
    await wait(ms);
    await route.continue().catch(() => {}); // The page may have stopped it.
  });
/** The requests of one method that the page sends from now on. */
function watch(page: Page, method: string) {
  const sent: Request[] = [];
  page.on("request", (one) => {
    if (one.method() === method && one.url().includes("/api/books")) sent.push(one);
  });
  return sent;
}

const books = (page: Page) => page.getByRole("list", { name: "Books" });
/** The titles on the screen, in order. */
const titles = (page: Page) => books(page).getByRole("listitem").getByRole("button");
const button = (within: Page | Locator, name: string) => within.getByRole("button", { name, exact: true });
const editor = (page: Page) => page.getByRole("dialog", { name: "Edit book" });
const question = (page: Page) => page.getByRole("dialog", { name: "Delete this book?" });
const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Search" });
const sortBy = (page: Page) => page.getByLabel("Sort by");
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

async function openBook(page: Page, name: string) {
  await button(books(page), name).click();
  await expect(editor(page)).toBeVisible();
}

test("filters in the URL", async ({ page, request }) => {
  await signIn(page);
  await save(
    request,
    row("Dune"),
    row("Dune Messiah", { copies: 5 }),
    row("Dune Atlas", { subgenre_id: HISTORY }),
    row("Emma", { subgenre_id: LITERARY }),
  );
  await page.goto("/catalog");
  await expect(titles(page)).toHaveCount(4);

  await button(page, "Fiction").click();
  await button(page, "Manga").click();
  await expect(titles(page)).toHaveText(["Dune", "Dune Messiah"]);

  // Each letter is searched for, and all of them make one place in the history.
  const before = await page.evaluate(() => history.length);
  for (const letter of "dune m") {
    await searchBox(page).press(letter === " " ? "Space" : letter);
    await page.waitForTimeout(450);
  }
  await expect(titles(page)).toHaveText(["Dune Messiah"]);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  await sortBy(page).selectOption("copies");

  const all = { genre_id: FICTION, subgenre_id: MANGA, q: "dune m", sort: "copies" };
  async function shown() {
    await expect.poll(() => query(page)).toEqual(all);
    await expect(titles(page)).toHaveText(["Dune Messiah"]);
    await expect(button(page, "Fiction")).toHaveAttribute("aria-pressed", "true");
    await expect(button(page, "Manga")).toHaveAttribute("aria-pressed", "true");
    await expect(searchBox(page)).toHaveValue("dune m");
    await expect(sortBy(page)).toHaveValue("copies");
  }
  await shown();
  await page.reload();
  await shown();

  await page.goBack(); // sort
  await expect(sortBy(page)).toHaveValue("title");
  await expect(searchBox(page)).toHaveValue("dune m");
  await page.goBack(); // search: the old text, none, is back in the box
  await expect(searchBox(page)).toHaveValue("");
  await expect(titles(page)).toHaveText(["Dune", "Dune Messiah"]);
  await page.waitForTimeout(500); // and the box does not search for the new text again
  expect(query(page)).toEqual({ genre_id: FICTION, subgenre_id: MANGA });
  await page.goForward();
  await expect(searchBox(page)).toHaveValue("dune m");
  await page.goForward();
  await shown();

  // Typing and at once a genre: both count.
  await searchBox(page).fill("atlas");
  await button(page, "All genres").click();
  await expect(titles(page)).toHaveText(["Dune Atlas"]);
  expect(query(page)).toEqual({ q: "atlas", sort: "copies" });

  // Back while the search still waits: the box follows the address.
  await searchBox(page).fill("emma");
  await page.goBack();
  await page.waitForTimeout(600);
  expect(param(page, "q")).toBe("dune m");
  await expect(searchBox(page)).toHaveValue("dune m");

  // Every change of a filter goes to page 1.
  await save(request, ...many(30));
  for (const change of [
    () => button(page, "Fiction").click(),
    () => sortBy(page).selectOption("copies"),
    () => searchBox(page).fill("Book"),
  ]) {
    await page.goto("/catalog?page=2");
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await change();
    await expect.poll(() => param(page, "page")).toBe(null);
    await expect(books(page)).toBeVisible();
  }

  // A genre that does not exist is no filter.
  await page.goto(`/catalog?genre_id=${UNKNOWN}&subgenre_id=${UNKNOWN}`);
  await expect(page.getByRole("status")).toHaveText("You have 38 books34 different titles. Some have several copies.");
  await expect(button(page, "All genres")).toHaveAttribute("aria-pressed", "true");

  // While the genre list is slow, its filter stays, also when something else changes.
  await slow(page, "**/api/taxonomy", 2500);
  const asked = watch(page, "GET");
  await page.goto(`/catalog?genre_id=${FICTION}&subgenre_id=${MANGA}`);
  await sortBy(page).selectOption("copies");
  await searchBox(page).fill("dune");
  await expect.poll(() => param(page, "q")).toBe("dune");
  expect(query(page)).toEqual({ genre_id: FICTION, subgenre_id: MANGA, q: "dune", sort: "copies" });
  expect(asked).toHaveLength(0);
  await expect(button(page, "Manga")).toHaveAttribute("aria-pressed", "true");
  await expect(titles(page)).toHaveText(["Dune Messiah", "Dune"]);
  expect(param(page, "genre_id")).toBe(FICTION);
});

test("literal search", async ({ page, request }) => {
  await signIn(page);
  await save(
    request,
    row("100%_ sure"),
    row("100 percent"),
    row('Say "yes"'),
    row("It's late"),
    row("Plain", { author: "a_b" }),
    row("Other", { author: "axb", publisher: "50% off" }),
    row("Back\\slash"),
  );
  await page.goto("/catalog");
  for (const [text, found] of [
    ["100%_", ["100%_ sure"]],
    ["%", ["100%_ sure", "Other"]],
    ["_", ["100%_ sure", "Plain"]],
    ['"yes"', ['Say "yes"']],
    ['"', ['Say "yes"']],
    ["'", ["It's late"]],
    ["\\", ["Back\\slash"]],
    ["a_b", ["Plain"]],
  ] as const) {
    await searchBox(page).fill(text);
    await expect.poll(() => param(page, "q")).toBe(text);
    await expect(titles(page), text).toHaveText([...found]);
    await page.reload(); // the address keeps it as it is
    await expect(searchBox(page)).toHaveValue(text);
    await expect(titles(page), text).toHaveText([...found]);
  }
});

test("newest answer wins", async ({ page, request }) => {
  await signIn(page);
  await save(request, row("Old answer"), row("New answer"));
  await page.goto("/catalog");
  await expect(titles(page)).toHaveCount(2);

  await slow(page, "**/api/books?q=old", 2000);
  const cancelled: string[] = [];
  page.on("requestfailed", (one) => cancelled.push(new URL(one.url()).search));

  const asked = page.waitForRequest("**/api/books?q=old");
  await searchBox(page).fill("old");
  await asked;
  await searchBox(page).fill("new");
  await expect(titles(page)).toHaveText(["New answer"]);
  await page.waitForTimeout(2500);
  await expect(titles(page)).toHaveText(["New answer"]);
  await expect(page.getByRole("status")).toHaveText("1 book found");
  await expect(alerts(page)).toHaveCount(0);
  expect(cancelled).toContain("?q=old");
});

test("pages", async ({ page, request }) => {
  await signIn(page);
  const ids = await save(request, ...many(60));
  await page.goto("/catalog");
  await expect(page.getByText("Page 1 of 3")).toBeVisible();
  await expect(titles(page)).toHaveCount(24);
  await expect(button(page, "Previous")).toBeDisabled();

  await button(page, "Next").click();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(titles(page).first()).toHaveText("Book 24");
  await button(page, "Next").click();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect(titles(page)).toHaveCount(12);
  await expect(button(page, "Next")).toBeDisabled();
  expect(param(page, "page")).toBe("3");
  await page.reload();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await page.goBack();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await page.goForward();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();

  // A page that is not there gives the last one, and takes no place of its own in the history.
  await page.goto("/catalog?page=99");
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  await expect.poll(() => param(page, "page")).toBe("3");
  await page.goBack();
  await expect(page.getByText("Page 3 of 3")).toBeVisible();
  expect(param(page, "page")).toBe("3");

  // The last book of the last page is deleted.
  for (const id of ids.slice(49)) await removeBook(request, id);
  await removeBook(request, ids[48]);
  const [last] = await save(request, row("Zulu"));
  expect(last).toBeTruthy();
  await page.goto("/catalog?page=3");
  await expect(titles(page)).toHaveText(["Zulu"]);
  await openBook(page, "Zulu");
  await button(editor(page), "Delete").click();
  await button(question(page), "Delete").click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(titles(page)).toHaveCount(24);
  await expect.poll(() => param(page, "page")).toBe("2");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

testBoth("edit", async ({ page, request }) => {
  await signIn(page);
  await save(request, row("Dune", { author: "Frank Herbert", publisher: "Ace", copies: 2 }));
  await page.goto("/catalog");
  const sent = watch(page, "PATCH");

  await openBook(page, "Dune");
  const dialog = editor(page);
  const title = dialog.getByLabel("Title");
  const author = dialog.getByLabel("Author");
  const publisher = dialog.getByLabel("Publisher");
  const genre = dialog.getByLabel("Genre");
  const copies = dialog.getByLabel("Copies");
  await expect(title).toHaveValue("Dune");
  await expect(author).toHaveValue("Frank Herbert");
  await expect(publisher).toHaveValue("Ace");
  await expect(genre).toHaveValue(MANGA);
  await expect(copies).toHaveValue("2");

  // Nothing changed, or only spaces: nothing is sent.
  await title.fill(" Dune ");
  await button(dialog, "Save").click();
  await expect(dialog).toBeHidden();
  expect(sent).toHaveLength(0);

  await openBook(page, "Dune");
  await title.fill("  Dune II ");
  await genre.selectOption(HISTORY);
  await copies.fill("4");
  await button(dialog, "Save").click();
  await expect(dialog).toBeHidden();
  expect(sent.map((one) => one.postDataJSON())).toEqual([{ title: "Dune II", subgenre_id: HISTORY, copies: 4 }]);
  await expect(page.getByText("Your changes are saved.")).toBeVisible();
  await expect(titles(page)).toHaveText(["Dune II"]);
  await expect(books(page)).toContainText("Non-Fiction: Biography, History & Society");
  expect(await stored(request)).toMatchObject([{ title: "Dune II", author: "Frank Herbert", copies: 4 }]);

  // One field alone, and a field can be emptied.
  await openBook(page, "Dune II");
  await publisher.fill("");
  await button(dialog, "Save").click();
  await expect(dialog).toBeHidden();
  expect(sent[1].postDataJSON()).toEqual({ publisher: "" });

  // What is wrong is said beside the field, and nothing is sent.
  await openBook(page, "Dune II");
  for (const wrong of ["0", "1.5", "1000001", "", "-1", "1e3", "two"]) {
    await copies.fill(wrong);
    await button(dialog, "Save").click();
    await expect(copies, wrong).toHaveAccessibleDescription("Enter a whole number from 1 to 1,000,000.");
    await expect(copies).toHaveAttribute("aria-invalid", "true");
    await expect(copies).toBeFocused();
  }
  await copies.fill("4");
  await title.fill("   ");
  await button(dialog, "Save").click();
  await expect(title).toHaveAccessibleDescription("Enter a title.");
  await title.fill("Dune II");
  for (const [field, name] of [
    [title, "title"],
    [author, "author"],
    [publisher, "publisher"],
  ] as const) {
    const old = await field.inputValue();
    await field.fill("x".repeat(1001));
    await button(dialog, "Save").click();
    await expect(field, name).toHaveAccessibleDescription("At most 1,000 characters. This has 1,001.");
    await field.fill(old);
  }
  await expectNoSidewaysScroll(page);
  expect(sent).toHaveLength(2);

  // 1,000 characters, an emoji counting as one, and 1,000,000 copies. A double tap sends one request.
  const long = "📚".repeat(1000);
  await title.fill(long);
  await author.fill("y".repeat(1000));
  await copies.fill("1000000");
  await slow(page, ONE_BOOK);
  await button(dialog, "Save").dblclick();
  await expect(button(dialog, "Delete")).toBeDisabled();
  await expect(dialog).toBeHidden();
  expect(sent).toHaveLength(3);
  expect(sent[2].postDataJSON()).toEqual({ title: long, author: "y".repeat(1000), copies: 1_000_000 });
  await expect(books(page)).toContainText("1,000,000");
  await expectNoSidewaysScroll(page);
});

test("edit into a duplicate", async ({ page, request }) => {
  await signIn(page);
  const [dune] = await save(request, row("Dune"), row("Emma", { copies: 3 }));
  await page.goto("/catalog");
  await openBook(page, "Dune");
  const dialog = editor(page);
  const title = dialog.getByLabel("Title");

  allowConsole(page, /status of 409/);
  await title.fill("EMMA");
  await button(dialog, "Save").click();
  await expect(alerts(page)).toHaveText("This book is already in the Catalog, with 3 copies. Nothing was changed.");
  await expect(title).toHaveValue("EMMA");
  await expect(dialog).toBeVisible();
  expect(await stored(request)).toMatchObject([{ title: "Dune" }, { title: "Emma", copies: 3 }]);

  // Another error keeps the text, and Try again sends it.
  await title.fill("Dune II");
  await failApi(page, ONE_BOOK, "database_unavailable", { times: 1 });
  await button(dialog, "Save").click();
  await expect(alerts(page)).toContainText("The library could not be reached.");
  await expect(alerts(page)).not.toContainText("already");
  await expect(title).toHaveValue("Dune II");
  await button(dialog, "Try again").click();
  await expect(dialog).toBeHidden();
  await expect(titles(page)).toHaveText(["Dune II", "Emma"]);

  // No connection.
  await openBook(page, "Dune II");
  await title.fill("Dune III");
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  await page.route(ONE_BOOK, (route) => route.abort("internetdisconnected"), { times: 1 });
  await button(dialog, "Save").click();
  await expect(alerts(page)).toContainText("There is no connection.");
  await expect(title).toHaveValue("Dune III");

  // Deleted meanwhile: says so, closes, and loads the list again.
  await removeBook(request, dune);
  allowConsole(page, /status of 404/);
  await button(dialog, "Save").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("This book was deleted.")).toBeVisible();
  await expect(titles(page)).toHaveText(["Emma"]);
});

test("delete", async ({ page, request }) => {
  await signIn(page);
  const ids = await save(request, row("Dune", { copies: 3 }), row("Emma"), row("Gone"));
  await page.goto("/catalog");
  const sent = watch(page, "DELETE");
  await openBook(page, "Dune");

  await button(editor(page), "Delete").click();
  await expect(question(page)).toContainText("Dune");
  await expect(question(page)).toContainText("3 copies will be removed from the Catalog. This cannot be undone.");
  await button(question(page), "Cancel").click();
  await expect(question(page)).toBeHidden();
  await expect(editor(page)).toBeVisible();
  await button(editor(page), "Delete").click();
  await page.keyboard.press("Escape");
  await expect(question(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeHidden();
  await expect(titles(page)).toHaveText(["Dune", "Emma", "Gone"]);
  expect(sent).toHaveLength(0);

  // An error keeps the question, and Try again deletes.
  await openBook(page, "Dune");
  await button(editor(page), "Delete").click();
  await failApi(page, ONE_BOOK, "database_unavailable", { times: 1 });
  await button(question(page), "Delete").click();
  await expect(question(page).getByRole("alert")).toContainText("The library could not be reached.");
  await button(question(page), "Try again").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("The book is deleted.")).toBeVisible();
  await expect(titles(page)).toHaveText(["Emma", "Gone"]);

  // A double tap deletes once.
  sent.length = 0;
  await slow(page, ONE_BOOK);
  await openBook(page, "Emma");
  await button(editor(page), "Delete").click();
  await expect(question(page)).toContainText("1 copy will be removed");
  await button(question(page), "Delete").dblclick();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(titles(page)).toHaveText(["Gone"]);
  expect(sent).toHaveLength(1);
  await page.unroute(ONE_BOOK);

  // Already deleted elsewhere.
  await openBook(page, "Gone");
  await button(editor(page), "Delete").click();
  await removeBook(request, ids[2]);
  allowConsole(page, /status of 404/);
  await button(question(page), "Delete").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("This book was deleted.")).toBeVisible();
  await expect(page.getByText("The Catalog is empty.")).toBeVisible();
});

test("a delete that fails after its question is closed is still told", async ({ page, request }) => {
  await signIn(page);
  await save(request, row("Dune"));
  await page.goto("/catalog");
  await openBook(page, "Dune");
  allowConsole(page, /status of 503/);
  await page.route(ONE_BOOK, async (route) => {
    await wait(1500);
    const error = { code: "database_unavailable", message: "No.", action: "retry" };
    await route.fulfill({ status: 503, json: { request_id: randomUUID(), error } });
  });
  const patched = watch(page, "PATCH");
  const remove = button(editor(page), "Delete");

  // Only the question closed: nothing else can be sent, and the question comes back with the error.
  await remove.click();
  await button(question(page), "Delete").click();
  await expect(button(question(page), "Cancel")).toBeDisabled(); // it is too late to cancel
  await page.keyboard.press("Escape");
  await expect(question(page)).toBeHidden();
  await expect(remove).toBeDisabled();
  await expect(button(editor(page), "Save")).toBeDisabled();
  await editor(page).getByLabel("Title").fill("Dune II");
  await editor(page).getByLabel("Title").press("Enter");
  await expect(question(page).getByRole("alert")).toContainText("The library could not be reached.");
  await expect(alerts(page)).toHaveCount(1); // none at the top of the page
  await button(question(page), "Cancel").click();
  await expect(alerts(page)).toHaveCount(0);
  await expect(remove).toBeEnabled();
  await expect(button(editor(page), "Save")).toBeEnabled();
  await expect(editor(page).getByLabel("Title")).toHaveValue("Dune II");
  expect(patched).toHaveLength(0);

  // Both closed: the error is at the top of the page, and Try again there deletes.
  await remove.click();
  await expect(question(page).getByRole("alert")).toHaveCount(0); // the old error is gone
  await button(question(page), "Delete").click();
  await page.keyboard.press("Escape");
  await button(editor(page), "Close").click();
  await expect(alerts(page)).toContainText("The library could not be reached.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.unroute(ONE_BOOK);
  await button(page, "Try again").click();
  await expect(page.getByText("The book is deleted.")).toBeVisible();
  await expect(alerts(page)).toHaveCount(0);
  expect(await stored(request)).toEqual([]);
});

test("closing the dialog while saving still tells the result", async ({ page, request }) => {
  await signIn(page);
  await save(request, row("Dune"), row("Emma"));
  await page.goto("/catalog");
  await slow(page, ONE_BOOK, 1000);

  await openBook(page, "Dune");
  await editor(page).getByLabel("Title").fill("Dune II");
  await button(editor(page), "Save").click();
  await button(editor(page), "Close").click();
  await expect(page.getByText("Your changes are saved.")).toBeVisible();
  await expect(titles(page)).toHaveText(["Dune II", "Emma"]);

  // Opened again before the save ends: that dialog stays, with what was typed in it.
  await openBook(page, "Dune II");
  await editor(page).getByLabel("Copies").fill("7");
  await button(editor(page), "Save").click();
  await button(editor(page), "Close").click();
  await openBook(page, "Dune II");
  await editor(page).getByLabel("Publisher").fill("Ace");
  await expect(page.getByRole("main").getByText("Your changes are saved.")).toBeAttached();
  await expect(books(page)).toContainText("7");
  await expect(editor(page).getByLabel("Publisher")).toHaveValue("Ace");
  await button(editor(page), "Close").click();

  allowConsole(page, /status of 409/);
  await openBook(page, "Dune II");
  await editor(page).getByLabel("Title").fill("Emma");
  await button(editor(page), "Save").click();
  await page.keyboard.press("Escape");
  await expect(alerts(page)).toContainText("Your changes were not saved: this book is already in the Catalog.");
});

test("export", async ({ page, request }) => {
  await signIn(page);
  await save(
    request,
    row("Dune", { author: "Frank Herbert", copies: 2 }),
    row("Dune Atlas", { subgenre_id: HISTORY }),
    row("Emma", { subgenre_id: LITERARY }),
  );
  // Notes which object URLs are made and freed.
  await page.addInitScript(() => {
    const urls = { made: [] as string[], freed: [] as string[] };
    Object.assign(window, { urls });
    const make = URL.createObjectURL.bind(URL);
    const free = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (file) => urls.made[urls.made.push(make(file)) - 1];
    URL.revokeObjectURL = (url) => void (urls.freed.push(url), free(url));
  });
  const urls = () => page.evaluate(() => (window as unknown as { urls: Record<string, string[]> }).urls);
  await page.clock.install();
  await page.goto(`/catalog?genre_id=${FICTION}&q=dune`);
  await expect(titles(page)).toHaveText(["Dune"]);

  const sent: Request[] = [];
  page.on("request", (one) => void (one.url().includes("/export") && sent.push(one)));
  await slow(page, "**/api/books/export?**");
  const download = page.waitForEvent("download");
  await button(page, "Export CSV").dblclick();
  const file = await download;
  expect(file.suggestedFilename()).toBe("catalog.csv");
  expect(await readFile(await file.path(), "utf8")).toBe(
    '\uFEFF"title","author","publisher","copies","genre","sub_genre"\r\n' +
      '"Dune","Frank Herbert","","2","Fiction","Manga"\r\n',
  );
  expect(sent).toHaveLength(1);
  expect(sent[0].headers().authorization).toBe("Bearer owner-token");

  await page.clock.fastForward(61_000);
  const { made, freed } = await urls();
  expect(made).toHaveLength(1);
  expect(freed).toEqual(made);

  // A failure is said, and Try again downloads.
  await page.unroute("**/api/books/export?**");
  await failApi(page, "**/api/books/export?**", "database_unavailable", { times: 1 });
  await button(page, "Export CSV").click();
  await expect(alerts(page)).toContainText("The library could not be reached.");
  // Try again takes the filter of now.
  await searchBox(page).fill("emma");
  await expect(titles(page)).toHaveText(["Emma"]);
  const second = page.waitForEvent("download");
  await button(page, "Try again").click();
  expect(await readFile(await (await second).path(), "utf8")).toContain('"Emma"');
  await expect(alerts(page)).toHaveCount(0);

  // Text that still waits for its search counts. The clock stands still, so the search cannot start by itself.
  await page.clock.pauseAt(Date.now() + 3_600_000);
  for (const [text, found] of [
    ["dune", ["title", "Dune"]],
    ["zzz", ["title"]],
  ] as const) {
    await searchBox(page).fill(text);
    const next = page.waitForEvent("download");
    await button(page, "Export CSV").click();
    const lines = (await readFile(await (await next).path(), "utf8")).trim().split("\r\n");
    expect(lines.map((line) => line.split('"')[1])).toEqual([...found]);
    await expect.poll(() => param(page, "q")).toBe(text);
    if (text === "dune") await expect(titles(page)).toHaveText(["Dune"]);
  }
  await page.clock.resume();

  // The demo has no export, and asks the server for no books.
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("lkks-mode", "demo");
  });
  const asked = watch(page, "GET");
  await page.goto("/catalog");
  await expect(page.getByText("The Catalog is empty.")).toBeVisible();
  await expect(button(page, "Export CSV")).toHaveCount(0);
  expect(asked).toHaveLength(0);
});

test("nothing to show", async ({ page, request }) => {
  await signIn(page);
  await page.goto("/catalog");
  await expect(page.getByText("The Catalog is empty. Scan some covers to fill it.")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("No books yet.");
  await expect(button(page, "Export CSV")).toHaveCount(0);
  await expect(button(page, "Clear filters")).toHaveCount(0);
  await page.getByRole("link", { name: "Scan books" }).click();
  await expect(page).toHaveURL(/\/scan$/);

  await save(request, row("Dune"));
  await page.goto(`/catalog?genre_id=${FICTION}&subgenre_id=${MANGA}&q=zzz`);
  await expect(page.getByText("No book matches these filters:")).toBeVisible();
  await expect(page.getByRole("main").getByRole("listitem")).toHaveText([
    "Search: zzz",
    "Genre: Fiction",
    "Sub-genre: Manga",
  ]);
  await expect(page.getByRole("status")).toHaveText("No books found.");
  await expect(page.getByRole("link", { name: "Scan books" })).toHaveCount(0);
  await expect(button(page, "Export CSV")).toHaveCount(0);
  await button(page, "Clear filters").dblclick();
  await expect(titles(page)).toHaveText(["Dune"]);
  await expect(searchBox(page)).toHaveValue("");
  await expect(button(page, "All genres")).toHaveAttribute("aria-pressed", "true");
  expect(query(page)).toEqual({});

  // An error is not "no books".
  await failApi(page, "**/api/books?**", "database_unavailable", { times: 1 });
  await page.reload();
  await expect(alerts(page)).toContainText("The library could not be reached.");
  await expect(page.getByRole("status")).toHaveText("The books could not be loaded.");
  await expect(page.getByText("The Catalog is empty.")).toHaveCount(0);
  await button(page, "Try again").click();
  await expect(titles(page)).toHaveText(["Dune"]);
  await expect(alerts(page)).toHaveCount(0);
});

/** Presses Tab until this has the focus. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 60; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("accessible", async ({ page, request }) => {
  await signIn(page);
  await save(request, row("Dune"), row("Emma"), ...many(30));
  await page.goto("/catalog");
  await expect(books(page)).toBeVisible();
  await expectAccessible(page);

  // Filter and search.
  await tabTo(page, button(page, "Fiction"));
  await page.keyboard.press("Enter");
  await tabTo(page, button(page, "Manga"));
  await page.keyboard.press("Space");
  await tabTo(page, searchBox(page));
  await page.keyboard.type("dune");
  await page.keyboard.press("Enter");
  await expect(titles(page)).toHaveText(["Dune"]);
  await tabTo(page, button(page, "Clear text"));
  await tabTo(page, sortBy(page));

  // Open, and Escape gives the focus back.
  const dune = button(books(page), "Dune");
  await tabTo(page, dune);
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeVisible();
  await expect(editor(page).locator(":focus")).toHaveCount(1);
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeHidden();
  await expect(dune).toBeFocused();

  // Edit and save with Enter.
  await page.keyboard.press("Enter");
  await tabTo(page, editor(page).getByLabel("Copies"));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeHidden();
  await expect(books(page)).toContainText("5");
  await expect(dune).toBeFocused();

  // Delete, cancel, and the focus goes back step by step.
  await page.keyboard.press("Enter");
  const remove = button(editor(page), "Delete");
  await tabTo(page, remove);
  await page.keyboard.press("Enter");
  await expect(question(page)).toBeVisible();
  await expectAccessible(page);
  await tabTo(page, button(question(page), "Cancel"));
  await page.keyboard.press("Enter");
  await expect(question(page)).toBeHidden();
  await expect(remove).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dune).toBeFocused();

  // After a delete the focus is not lost to the top of the page.
  await page.keyboard.press("Enter");
  await tabTo(page, remove);
  await page.keyboard.press("Enter");
  await tabTo(page, button(question(page), "Delete"));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("No book matches these filters:")).toBeVisible();
  await expect(page.getByRole("region", { name: "Results" }).locator("[tabindex]")).toBeFocused(); // above the results

  // Pages by keyboard.
  await tabTo(page, button(page, "Clear filters"));
  await page.keyboard.press("Enter");
  await tabTo(page, button(page, "Next"));
  await page.keyboard.press("Enter");
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expectAccessible(page);
});
