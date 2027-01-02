import type { APIRequestContext, Locator, Page, Route } from "@playwright/test";

import { newBatch, newRow } from "../../lib/batch";
import {
  alerts,
  allowConsole,
  BACKEND,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  failApi,
  OWNER,
  OWNER_ID,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const TAXONOMY = "**/api/taxonomy";
const ID = "00000000-0000-4000-8000-0000000000";
const [NON_FICTION, FICTION] = [ID + "10", ID + "20"];
const [BIOGRAPHY, MANGA] = [ID + "11", ID + "24"];
const START = ["Non-Fiction", "Fiction", "Children’s Books"];
const NON_FICTION_SUBS = [
  "Biography, History & Society",
  "Self-Help, Lifestyle & Practical",
  "Education, Science, Arts & Literature",
];
const USED = "This name is already used.";
const ELSEWHERE = "has already been changed or deleted, maybe in another tab. The list has been loaded again.";

type Genre = { id: string; name: string; subgenres: { id: string; name: string }[] };

// ---- The page ----

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, label: string) => page.getByRole("textbox", { name: label, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");
const confirm = (page: Page) => dialog(page).getByRole("button", { name: /Delete|delete/ });
const select = (page: Page) => page.getByRole("combobox", { name: "Move the books to" });
const genreNames = (page: Page) => page.locator("main h2[id^='genre-']");
const subNames = (page: Page, genre: string) =>
  page.getByRole("list", { name: `Sub-genres of ${genre}`, exact: true }).locator("p.wrap-anywhere");

async function open(page: Page) {
  await signIn(page);
  await page.goto("/genres");
  await expect(button(page, "Add genre")).toBeVisible();
}

const menu = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name }).click();

/** Counts the changes that the page sends. */
function changes(page: Page) {
  const sent: object[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/taxonomy")) sent.push(request.postDataJSON());
  });
  return sent;
}

/** Holds every change back until `release` is called. */
async function hold(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(TAXONOMY, async (route) => {
    if (route.request().method() === "POST") await released;
    await route.fallback();
  });
  return release;
}

/** The backend does the next change, but its answer never reaches the page. */
async function loseReply(page: Page) {
  allowConsole(page, /ERR_FAILED|ERR_CONNECTION/);
  await page.route(
    TAXONOMY,
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
}

// ---- The backend, as another tab would use it ----

async function list(request: APIRequestContext): Promise<Genre[]> {
  return (await (await request.get(`${BACKEND}/api/taxonomy`)).json()).genres;
}

async function post(request: APIRequestContext, data: object): Promise<Genre[]> {
  const reply = await request.post(`${BACKEND}/api/taxonomy`, { data, headers: OWNER });
  expect(reply.ok(), await reply.text()).toBe(true);
  return (await reply.json()).genres;
}

async function saveBook(request: APIRequestContext, title: string, subgenre_id: string) {
  const item = { receipt: crypto.randomUUID(), title, author: "", publisher: "", subgenre_id, copies: 1 };
  const data = { request_id: crypto.randomUUID(), items: [item] };
  expect((await request.post(`${BACKEND}/api/books/save`, { data, headers: OWNER })).ok()).toBe(true);
}

async function books(request: APIRequestContext): Promise<{ title: string; subgenre: string }[]> {
  return (await (await request.get(`${BACKEND}/api/books`, { headers: OWNER })).json()).items;
}

// ---- The checklist ----

testBoth("changes", async ({ page, request }) => {
  await open(page);
  const sent = changes(page);

  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("  Bandes dessinées 📚 ");
  await field(page, "Its first sub-genre").fill("Albums");
  await field(page, "Its first sub-genre").press("Enter");
  await expect(genreNames(page)).toHaveText([...START, "Bandes dessinées 📚"]);
  await expect(button(page, "Add genre")).toBeFocused();

  await button(page, "Add sub-genre to Bandes dessinées 📚").click();
  await field(page, "Name of the new sub-genre").fill("Zines");
  await button(page, "Add").click();
  await expect(subNames(page, "Bandes dessinées 📚")).toHaveText(["Albums", "Zines"]);

  await button(page, "Rename Fiction").click();
  await expect(field(page, "New name of the genre")).toHaveValue("Fiction");
  await field(page, "New name of the genre").fill("Stories");
  await field(page, "New name of the genre").press("Enter");
  await expect(genreNames(page).nth(1)).toHaveText("Stories");
  await expect(button(page, "Rename Stories")).toBeFocused();

  await button(page, "Rename Zines").click();
  await field(page, "New name of the sub-genre").fill("Fanzines");
  await button(page, "Save").click();
  await expect(subNames(page, "Bandes dessinées 📚")).toHaveText(["Albums", "Fanzines"]);
  expect(sent).toHaveLength(4);

  // Escape cancels, and an unchanged name is no mistake.
  await button(page, "Rename Stories").click();
  await field(page, "New name of the genre").fill("Nothing");
  await field(page, "New name of the genre").press("Escape");
  await expect(genreNames(page).nth(1)).toHaveText("Stories");
  await expect(button(page, "Rename Stories")).toBeFocused();
  expect(sent).toHaveLength(4);
  await button(page, "Rename Stories").click();
  await field(page, "New name of the genre").press("Enter");
  await expect(button(page, "Rename Stories")).toBeFocused();
  await expect(genreNames(page).nth(1)).toHaveText("Stories");

  await button(page, "Move Stories up").click();
  const order = ["Stories", "Non-Fiction", "Children’s Books", "Bandes dessinées 📚"];
  await expect(genreNames(page)).toHaveText(order);
  await button(page, "Move Albums down").click();
  await expect(subNames(page, "Bandes dessinées 📚")).toHaveText(["Fanzines", "Albums"]);
  await expectNoSidewaysScroll(page);

  await page.reload();
  await expect(genreNames(page)).toHaveText(order);
  await expect(subNames(page, "Bandes dessinées 📚")).toHaveText(["Fanzines", "Albums"]);
  expect((await list(request)).map((genre) => genre.name)).toEqual(order);

  await menu(page, "Catalog");
  const filters = (name: string) => page.getByRole("group", { name, exact: true }).getByRole("button");
  await expect(filters("Genres")).toHaveText(["All genres", ...order]);
  await button(page, "Bandes dessinées 📚").click();
  await expect(filters("Sub-genres")).toHaveText(["All sub-genres", "Fanzines", "Albums"]);
});

test("used name", async ({ page }) => {
  await open(page);
  allowConsole(page, /status of 422/);

  await button(page, "Add genre").click();
  const name = field(page, "Name of the new genre");
  await name.fill("fiction");
  await field(page, "Its first sub-genre").fill("Any");
  await button(page, "Add").click();
  await expect(name).toHaveAccessibleDescription(USED);
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("fiction");
  await expect(field(page, "Its first sub-genre")).toHaveValue("Any");
  await name.fill("Poetry");
  await expect(page.getByText(USED)).toHaveCount(0);
  await name.press("Enter");
  await expect(genreNames(page)).toHaveText([...START, "Poetry"]);

  await button(page, "Add sub-genre to Fiction").click();
  const sub = field(page, "Name of the new sub-genre");
  await sub.fill("MANGA");
  await sub.press("Enter");
  await expect(sub).toHaveAccessibleDescription(USED);
  await expect(sub).toHaveValue("MANGA");
  await sub.press("Escape");

  await button(page, "Rename Poetry").click();
  const renamed = field(page, "New name of the genre");
  await renamed.fill("Non-Fiction");
  await renamed.press("Enter");
  await expect(renamed).toHaveAccessibleDescription(USED);
  await expect(renamed).toHaveValue("Non-Fiction");
  await expect(alerts(page)).toHaveText([USED]);
});

test("delete and move", async ({ page, request }) => {
  await saveBook(request, "Akira", MANGA);
  await open(page);
  const sent = changes(page);
  allowConsole(page, /status of 409/);

  await button(page, "Delete Graphics").click();
  await expect(dialog(page)).toContainText("Delete “Graphics”?");
  expect(sent).toHaveLength(0);
  await confirm(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Graphics")).toHaveCount(0);
  expect(sent).toHaveLength(1);

  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await expect(dialog(page)).toContainText("Books use this sub-genre.");
  await expect(select(page)).toBeFocused();
  await button(page, "Move books and delete").click();
  await expect(select(page)).toHaveAccessibleDescription(/Choose a sub-genre\./);
  expect(sent).toHaveLength(2);
  await select(page).selectOption({ label: "Genre Fiction" });
  await button(page, "Move books and delete").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Manga")).toHaveCount(0);
  expect(await books(request)).toMatchObject([{ title: "Akira", subgenre: "Genre Fiction" }]);

  // A whole genre that books use.
  await button(page, "Delete Fiction").click();
  await confirm(page).click();
  await expect(dialog(page)).toContainText("Books use this genre.");
  await select(page).selectOption(BIOGRAPHY);
  await button(page, "Move books and delete").click();
  await expect(genreNames(page)).toHaveText(["Non-Fiction", "Children’s Books"]);
  await expect(dialog(page)).toHaveCount(0);
  expect(await books(request)).toMatchObject([{ title: "Akira", subgenre: "Biography, History & Society" }]);
});

test("targets", async ({ page, request }) => {
  await saveBook(request, "Akira", MANGA);
  await open(page);
  allowConsole(page, /status of 409/);
  const everything = (await list(request)).flatMap((genre) => genre.subgenres.map((sub) => sub.name));

  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await expect(select(page).locator("option")).toHaveText([
    "Choose a sub-genre",
    ...everything.filter((name) => name !== "Manga"),
  ]);
  await button(page, "Cancel").click();

  await button(page, "Delete Fiction").click();
  await confirm(page).click();
  const fiction = (await list(request))[1].subgenres.map((sub) => sub.name);
  await expect(select(page).locator("option")).toHaveText([
    "Choose a sub-genre",
    ...everything.filter((name) => !fiction.includes(name)),
  ]);
  await expect(select(page).locator("optgroup")).toHaveCount(2);
  await expect(select(page).locator("optgroup[label='Fiction']")).toHaveCount(0);
});

test("keep one", async ({ page, request }) => {
  const [first, ...others] = await list(request);
  for (const { id } of others) await post(request, { action: "delete_genre", id });
  for (const { id } of first.subgenres.slice(2)) await post(request, { action: "delete_subgenre", id });
  await open(page);
  const genreNote = page.getByText("The last genre cannot be deleted.");
  const subNote = page.getByText("The last sub-genre of a genre cannot be deleted.");

  await expect(genreNote).toBeVisible();
  await expect(subNote).toHaveCount(0);
  await expect(button(page, "Delete Non-Fiction")).toHaveCount(0);

  await button(page, `Delete ${NON_FICTION_SUBS[1]}`).click();
  await confirm(page).click();
  await expect(subNote).toBeVisible();
  await expect(page.getByRole("button", { name: /^Delete/ })).toHaveCount(0);

  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("Comics");
  await field(page, "Its first sub-genre").fill("Strips");
  await button(page, "Add").click();
  await expect(button(page, "Delete Non-Fiction")).toBeVisible();
  await expect(button(page, "Delete Comics")).toBeVisible();
  await expect(genreNote).toHaveCount(0);
});

/** The rows of the batch as the browser has stored them. */
const storedRows = (page: Page) =>
  page.evaluate(async (key) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const opening = indexedDB.open("lkks");
      opening.onsuccess = () => resolve(opening.result);
    });
    const batch = await new Promise<{ rows: { title: string; subgenreId: string | null; check: string[] }[] }>(
      (resolve) => {
        const reading = db.transaction("batches").objectStore("batches").get([key, "current"]);
        reading.onsuccess = () => resolve(reading.result);
      },
    );
    db.close();
    return batch.rows.map(({ title, subgenreId, check }) => ({ title, subgenreId, check }));
  }, `owner:${OWNER_ID}`);

test("open batch", async ({ page }) => {
  const row = (title: string, subgenreId: string) => newRow({ title, subgenreId, read: "ok", sorted: true });
  const batch = { ...newBatch(), phase: "review" as const, rows: [row("Akira", MANGA), row("Mandela", BIOGRAPHY)] };
  await signIn(page);
  await seedBatch(page, batch);
  await page.goto("/genres");

  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect
    .poll(() => storedRows(page))
    .toEqual([
      { title: "Akira", subgenreId: null, check: ["genre"] },
      { title: "Mandela", subgenreId: BIOGRAPHY, check: [] },
    ]);
});

test("owner only", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Genres" })).toBeVisible();

  await page.evaluate(() => localStorage.clear());
  await startDemo(page);
  const sent = changes(page);
  await page.goto("/genres");
  await expect(page).toHaveURL(/\/scan$/);
  await expect(page.getByRole("navigation").getByRole("link", { name: "Catalog" })).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("link", { name: "Genres" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Genres" })).toHaveCount(0);
  expect(sent).toHaveLength(0);
});

/** Presses Tab until the control has the focus. */
async function tabTo(page: Page, name: string, role: "button" | "combobox" = "button") {
  const wanted = page.getByRole(role, { name, exact: true });
  for (let presses = 0; presses < 90; presses++) {
    if (await wanted.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(wanted).toBeFocused();
  await expect(wanted).not.toHaveCSS("outline-style", "none");
}

test("accessible", async ({ page, request }) => {
  await saveBook(request, "Akira", MANGA);
  await open(page);
  allowConsole(page, /status of 409/);
  await expectAccessible(page);

  await tabTo(page, "Rename Non-Fiction");
  await page.keyboard.press("Enter");
  await expect(field(page, "New name of the genre")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "Rename Non-Fiction")).toBeFocused();

  await tabTo(page, "Move Non-Fiction down");
  await page.keyboard.press("Space");
  await expect(genreNames(page).first()).toHaveText("Fiction");
  await expect(page.getByRole("status").filter({ hasText: "“Non-Fiction” is now number 2." })).toHaveCount(1);
  await expect(button(page, "Move Non-Fiction down")).toBeFocused();

  await tabTo(page, "Add genre");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(field(page, "Name of the new genre")).toHaveAccessibleDescription("Type a name.");
  await expectAccessible(page);
  await page.keyboard.type("Poetry");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Haiku");
  await page.keyboard.press("Enter");
  await expect(genreNames(page)).toHaveCount(4);

  await page.reload();
  await expect(button(page, "Add genre")).toBeVisible();
  await tabTo(page, "Delete Manga");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Manga")).toBeFocused();

  await page.keyboard.press("Enter");
  await tabTo(page, "Delete");
  await page.keyboard.press("Enter");
  await expect(select(page)).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.type("Genre Fiction");
  await tabTo(page, "Move books and delete");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Fiction", exact: true })).toBeFocused();
  expect(await books(request)).toMatchObject([{ subgenre: "Genre Fiction" }]);
});

// ---- What the checklist does not name ----

test("only one change runs at a time, also after leaving the screen", async ({ page }) => {
  await open(page);
  const sent = changes(page);
  const release = await hold(page);

  await button(page, "Move Fiction up").dblclick();
  await expect.poll(() => sent.length).toBe(1);
  await expect(button(page, "Move Manga up")).toHaveAttribute("aria-disabled", "true");
  await button(page, "Move Manga up").press("Enter");
  await button(page, "Move Non-Fiction down").click({ force: true });
  await button(page, "Rename Manga").click();
  await field(page, "New name of the sub-genre").fill("Comics");
  await field(page, "New name of the sub-genre").press("Enter");
  await button(page, "Delete Graphics").click();
  await confirm(page).click({ force: true });
  await page.keyboard.press("Escape");
  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("Poetry");
  await field(page, "Its first sub-genre").fill("Haiku");
  await field(page, "Its first sub-genre").press("Enter");

  await menu(page, "Scan");
  await expect(page).toHaveURL(/\/scan$/);
  await menu(page, "Genres");
  await expect(button(page, "Move Manga up")).toHaveAttribute("aria-disabled", "true");
  await button(page, "Move Manga up").press("Enter");
  expect(sent).toHaveLength(1);

  release();
  await expect(genreNames(page).first()).toHaveText("Fiction");
  await expect(button(page, "Move Manga up")).not.toHaveAttribute("aria-disabled");
  expect(sent).toHaveLength(1);
});

/** The second click of a double tap, on whatever is under it by then. */
async function secondTap(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}

test.describe("touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a double tap does one thing", async ({ page }) => {
    await open(page);
    const sent = changes(page);

    // The second tap comes after the list has moved: another item's Up is under the finger by then.
    const [first, second] = NON_FICTION_SUBS;
    const box = (await button(page, `Move ${second} up`).boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(subNames(page, "Non-Fiction").first()).toHaveText(second);
    await expect(button(page, `Move ${first} up`)).not.toHaveAttribute("aria-disabled");
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(subNames(page, "Non-Fiction").first()).toHaveText(second);
    expect(sent).toHaveLength(1);

    // Whatever the second tap lands on, the dialog stays and nothing is deleted.
    await button(page, "Delete Graphics").dblclick();
    await expect(dialog(page)).toBeVisible();
    await secondTap(page, button(page, "Cancel"));
    await secondTap(page, button(page, "Close"));
    await expect(dialog(page)).toBeVisible();
    await expect(button(page, "Delete Graphics")).toHaveCount(1);
    expect(sent).toHaveLength(1);
    await confirm(page).dblclick();
    await expect(dialog(page)).toHaveCount(0);
    expect(sent).toHaveLength(2);

    await button(page, "Add genre").dblclick();
    await field(page, "Name of the new genre").fill("Poetry");
    await field(page, "Its first sub-genre").fill("Haiku");
    await button(page, "Add").dblclick();
    await expect(genreNames(page)).toHaveCount(4);
    expect(sent).toHaveLength(3);
    await expect(alerts(page)).toHaveCount(0);
  });

  test("two real taps on Delete leave the dialog open", async ({ page }) => {
    await open(page);
    await button(page, "Move Non-Fiction down").tap();
    await expect(genreNames(page).first()).toHaveText("Fiction");
    await expect(button(page, "Move Manga up")).not.toHaveAttribute("aria-disabled");
    await button(page, "Delete Graphics").scrollIntoViewIfNeeded();
    const box = (await button(page, "Delete Graphics").boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.touchscreen.tap(x, y);
    await expect(dialog(page)).toBeVisible();
    await page.touchscreen.tap(x, y);
    await expect(dialog(page)).toBeVisible();
    await button(page, "Cancel").tap();
    await expect(dialog(page)).toHaveCount(0);
  });

  test("a form that gets an error keeps its buttons above the menu", async ({ page }) => {
    await open(page);
    await button(page, "Add genre").click();
    await field(page, "Name of the new genre").fill("Poetry");
    await field(page, "Its first sub-genre").fill("Haiku");
    // Add sits just above the menu when it is tapped.
    const menuTop = (await page.getByRole("navigation").boundingBox())!.y;
    await button(page, "Add").evaluate((element, top) => {
      window.scrollBy(0, element.getBoundingClientRect().bottom - top + 4);
    }, menuTop);
    await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
    await button(page, "Add").tap();
    await expect(alerts(page)).toBeVisible();
    for (const name of ["Try again", "Add", "Cancel"]) {
      await expect
        .poll(async () => {
          const box = (await button(page, name).boundingBox())!;
          return box.y + box.height;
        })
        .toBeLessThanOrEqual(menuTop);
    }
  });
});

testBoth("focus stays on the moved item, and it stays in view", async ({ page }) => {
  await open(page);
  const down = button(page, "Move Non-Fiction down");
  await down.focus();
  await page.keyboard.press("Enter");
  await expect(genreNames(page).nth(1)).toHaveText("Non-Fiction");
  await expect(down).toBeFocused();
  await expect(down).toBeInViewport({ ratio: 1 });
  await expect(down).not.toHaveAttribute("aria-disabled");
  await page.keyboard.press("Enter");
  await expect(genreNames(page).nth(2)).toHaveText("Non-Fiction");
  await expect(down).toHaveAttribute("aria-disabled", "true");
  await expect(down).toBeFocused();
  await expect(down).toBeInViewport({ ratio: 1 });
  const menuTop = (await page.getByRole("navigation").boundingBox())!;
  const box = (await down.boundingBox())!;
  if (page.viewportSize()!.width < 768) expect(box.y + box.height).toBeLessThanOrEqual(menuTop.y);

  const up = button(page, `Move ${NON_FICTION_SUBS[2]} up`);
  await up.click();
  await up.click();
  await expect(subNames(page, "Non-Fiction").first()).toHaveText(NON_FICTION_SUBS[2]);
  await expect(up).toHaveAttribute("aria-disabled", "true");
  await expect(up).toBeFocused();
});

test("an older answer of reload does not replace a newer list", async ({ page, request }) => {
  await open(page);
  await post(request, { action: "delete_subgenre", id: MANGA });
  allowConsole(page, /status of 404/);

  // The list that is loaded after "not found" arrives late, as it was before the next change.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let fetched = false;
  await page.route(TAXONOMY, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    fetched = true;
    await released;
    await route.fulfill({ response });
  });
  await button(page, "Move Manga up").click();
  await expect.poll(() => fetched).toBe(true);
  await button(page, "Move Fiction up").click();
  await expect(genreNames(page).first()).toHaveText("Fiction");
  release();
  await expect(page.getByText(ELSEWHERE)).toBeVisible();
  await expect(genreNames(page).first()).toHaveText("Fiction");
});

test("a lost reply to an add ends well", async ({ page, request }) => {
  await open(page);
  allowConsole(page, /status of 422/);

  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("Poetry");
  await field(page, "Its first sub-genre").fill("Haiku");
  await loseReply(page);
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  await expect(field(page, "Name of the new genre")).toHaveValue("Poetry");
  await button(page, "Try again").click();
  await expect(genreNames(page)).toHaveText([...START, "Poetry"]);
  await expect(field(page, "Name of the new genre")).toHaveCount(0);
  await expect(alerts(page)).toHaveCount(0);

  await button(page, "Add sub-genre to Poetry").click();
  await field(page, "Name of the new sub-genre").fill("Odes");
  await loseReply(page);
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  await button(page, "Add").click();
  await expect(subNames(page, "Poetry")).toHaveText(["Haiku", "Odes"]);
  await expect(field(page, "Name of the new sub-genre")).toHaveCount(0);
  await expect(page.getByText(USED)).toHaveCount(0);
  expect((await list(request))[3].subgenres).toHaveLength(2);
});

/** The list cannot be loaded until the returned function is called. Changes still work. */
async function noList(page: Page) {
  allowConsole(page, /ERR_FAILED|ERR_CONNECTION/);
  const handler = (route: Route) => (route.request().method() === "GET" ? route.abort("failed") : route.fallback());
  await page.route(TAXONOMY, handler);
  return () => page.unroute(TAXONOMY, handler);
}

test("a lost reply to a delete ends well", async ({ page, request }) => {
  await saveBook(request, "Akira", MANGA);
  await open(page);
  allowConsole(page, /status of (404|409)/);

  await button(page, "Delete Graphics").click();
  await loseReply(page);
  await confirm(page).click();
  await button(page, "Try again").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Graphics")).toHaveCount(0);
  await expect(page.getByText(ELSEWHERE)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "“Graphics” was deleted." })).toHaveCount(1);

  // With books to move, two lost replies, and then a list that does not come at first.
  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await select(page).selectOption({ label: "Genre Fiction" });
  await loseReply(page);
  await button(page, "Move books and delete").click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await loseReply(page);
  await button(page, "Move books and delete").click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  const again = await noList(page);
  await button(page, "Move books and delete").click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await again();
  await button(page, "Move books and delete").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Manga")).toHaveCount(0);
  await expect(page.getByText(ELSEWHERE)).toHaveCount(0);
  expect(await books(request)).toMatchObject([{ subgenre: "Genre Fiction" }]);
});

test("a lost add whose list cannot be loaded, and a lost rename, end well", async ({ page, request }) => {
  await open(page);
  allowConsole(page, /status of 422/);

  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("Poetry");
  await field(page, "Its first sub-genre").fill("Haiku");
  await loseReply(page);
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  await loseReply(page); // The refusal is lost too.
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  const again = await noList(page);
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  await again();
  await button(page, "Add").click();
  await expect(genreNames(page)).toHaveText([...START, "Poetry"]);
  await expect(field(page, "Name of the new genre")).toHaveCount(0);
  await expect(page.getByText(USED)).toHaveCount(0);
  await expect(alerts(page)).toHaveCount(0);

  await button(page, "Rename Poetry").click();
  await field(page, "New name of the genre").fill("Verse");
  await loseReply(page);
  await button(page, "Save").click();
  await expect(alerts(page)).toBeVisible();
  await button(page, "Try again").click();
  await expect(genreNames(page)).toHaveText([...START, "Verse"]);
  await expect(field(page, "New name of the genre")).toHaveCount(0);
  expect((await list(request)).map((genre) => genre.name)).toEqual([...START, "Verse"]);
});

test("a change after a lost reply does not hide what the lost one did", async ({ page, request }) => {
  await open(page);
  allowConsole(page, /status of (404|409|422)/);

  // The name on the screen is the old one, so typing it again is a real change.
  await button(page, "Rename Fiction").click();
  await field(page, "New name of the genre").fill("Stories");
  await loseReply(page);
  await button(page, "Save").click();
  await expect(alerts(page)).toBeVisible();
  await menu(page, "Scan");
  await expect(page).toHaveURL(/\/scan$/);
  await menu(page, "Genres");
  await button(page, "Rename Fiction").click();
  await button(page, "Save").click();
  await expect(button(page, "Rename Fiction")).toBeFocused();
  expect((await list(request)).map((genre) => genre.name)).toEqual(START);

  // Another change, lost too at first, shows the added genre. Its own form still ends well.
  await button(page, "Add genre").click();
  await field(page, "Name of the new genre").fill("Poetry");
  await field(page, "Its first sub-genre").fill("Haiku");
  await loseReply(page);
  await button(page, "Add").click();
  await expect(alerts(page)).toBeVisible();
  await loseReply(page);
  await button(page, "Move Manga up").click();
  await expect(alerts(page)).toHaveCount(2);
  await button(page, "Move Manga up").click();
  await expect(genreNames(page)).toHaveText([...START, "Poetry"]);
  await button(page, "Add").click();
  await expect(field(page, "Name of the new genre")).toHaveCount(0);
  await expect(page.getByText(USED)).toHaveCount(0);

  // The books went to the first target, so this is not reported as done.
  await saveBook(request, "Akira", MANGA);
  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await select(page).selectOption({ label: "Genre Fiction" });
  await loseReply(page);
  await button(page, "Move books and delete").click();
  await expect(dialog(page).locator("[role='alert']")).toBeVisible();
  await select(page).selectOption({ label: "Graphics" });
  await button(page, "Move books and delete").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(`“Manga” ${ELSEWHERE}`)).toBeVisible();
  expect(await books(request)).toMatchObject([{ subgenre: "Genre Fiction" }]);
});

test("a name used in another tab is refused beside the field, and shown", async ({ page, request }) => {
  await open(page);
  allowConsole(page, /status of 422/);
  /** Enter in the field: refused, the text stays, and no message at the top. */
  async function refused(label: string, name: string) {
    await field(page, label).fill(name);
    await field(page, label).press("Enter");
    await expect(field(page, label)).toHaveAccessibleDescription(USED);
    await expect(field(page, label)).toHaveValue(name);
    await expect(alerts(page)).toHaveText([USED]);
  }

  await post(request, { action: "add_genre", name: "Poetry", subgenre_name: "Haiku" });
  await button(page, "Add genre").click();
  await field(page, "Its first sub-genre").fill("Odes");
  await refused("Name of the new genre", "poetry");
  await expect(genreNames(page)).toHaveText([...START, "Poetry"]);
  await field(page, "Name of the new genre").press("Escape");

  await post(request, { action: "add_subgenre", genre_id: FICTION, name: "Westerns" });
  await button(page, "Add sub-genre to Fiction").click();
  await refused("Name of the new sub-genre", "Westerns");
  await expect(subNames(page, "Fiction").last()).toHaveText("Westerns");
  await field(page, "Name of the new sub-genre").press("Escape");

  await post(request, { action: "add_genre", name: "Drama", subgenre_name: "Plays" });
  await button(page, "Rename Fiction").click();
  await refused("New name of the genre", "Drama");
  await expect(genreNames(page).last()).toHaveText("Drama");
  await field(page, "New name of the genre").press("Escape");
  await expect(genreNames(page)).toHaveText([...START, "Poetry", "Drama"]);

  await post(request, { action: "add_subgenre", genre_id: FICTION, name: "Fables" });
  await button(page, "Rename Manga").click();
  await refused("New name of the sub-genre", "Fables");
  await expect(subNames(page, "Fiction").last()).toHaveText("Fables");
});

test("a refusal that comes after leaving the screen names what was not saved", async ({ page }) => {
  await open(page);
  allowConsole(page, /status of 422/);
  const release = await hold(page);
  await button(page, "Rename Graphics").click();
  await field(page, "New name of the sub-genre").fill("Genre Fiction");
  await field(page, "New name of the sub-genre").press("Enter");
  await menu(page, "Scan");
  await expect(page).toHaveURL(/\/scan$/);
  release();
  await expect(alerts(page)).toContainText(`“Genre Fiction” was not saved. ${USED}`);
});

test("a name needs something to see, in any script", async ({ page }) => {
  await open(page);
  const sent = changes(page);
  await button(page, "Rename Fiction").click();
  const name = field(page, "New name of the genre");
  for (const invisible of ["\u200b", " \u200b\u200d\u2060 ", "\u00ad"]) {
    await name.fill(invisible);
    await name.press("Enter");
    await expect(name).toHaveAccessibleDescription("Type a name.");
  }
  expect(sent).toHaveLength(0);
  await name.press("Escape");

  let now = "Fiction";
  for (const wanted of ["📚", "?!", "2027", "Проза", "小説", "روايات", "👨‍👩‍👧", "+"]) {
    await button(page, `Rename ${now}`).click();
    await name.fill(wanted);
    await name.press("Enter");
    await expect(genreNames(page).nth(1)).toHaveText(wanted);
    now = wanted;
  }
});

test("a change in another tab is said, and the list is loaded again", async ({ page, request }) => {
  await saveBook(request, "Akira", MANGA);
  await open(page);
  allowConsole(page, /status of (404|409|422)/);

  await post(request, { action: "delete_subgenre", id: ID + "25" });
  await button(page, "Rename Graphics").click();
  await field(page, "New name of the sub-genre").fill("Art");
  await button(page, "Save").click();
  await expect(page.getByText(`“Graphics” ${ELSEWHERE}`)).toBeVisible();
  await expect(button(page, "Rename Graphics")).toHaveCount(0);

  // The chosen target is gone: the dialog stays and asks again.
  await button(page, "Delete Manga").click();
  await confirm(page).click();
  await select(page).selectOption({ label: "Genre Fiction" });
  await post(request, { action: "delete_subgenre", id: ID + "23" });
  await button(page, "Move books and delete").click();
  await expect(select(page)).toHaveAccessibleDescription(/That sub-genre no longer exists/);
  await expect(select(page)).toHaveValue("");
  await expect(select(page).locator("option", { hasText: "Genre Fiction" })).toHaveCount(0);

  // What is being deleted is gone: the dialog closes.
  await select(page).selectOption(BIOGRAPHY);
  await post(request, { action: "delete_subgenre", id: MANGA, move_books_to: BIOGRAPHY });
  await button(page, "Move books and delete").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(`“Manga” ${ELSEWHERE}`)).toBeVisible();
  await expect(button(page, "Rename Manga")).toHaveCount(0);

  await post(request, { action: "delete_genre", id: FICTION });
  await button(page, "Move Fiction up").click();
  await expect(page.getByText(`“Fiction” ${ELSEWHERE}`)).toBeVisible();
  await expect(genreNames(page)).toHaveText(["Non-Fiction", "Children’s Books"]);

  await post(request, { action: "delete_genre", id: NON_FICTION, move_books_to: ID + "31" });
  await button(page, "Delete Children’s Books").click();
  await confirm(page).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText("The last genre cannot be deleted.")).toBeVisible();
});

test("a failed change keeps what was typed and can be tried again", async ({ page }) => {
  await open(page);

  await button(page, "Rename Fiction").click();
  const name = field(page, "New name of the genre");
  await name.fill("Stories");
  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await name.press("Enter");
  await expect(alerts(page)).toContainText("could not be reached");
  await expect(name).toHaveValue("Stories");
  await button(page, "Try again").click();
  await expect(genreNames(page).nth(1)).toHaveText("Stories");
  await expect(alerts(page)).toHaveCount(0);

  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await button(page, "Move Stories up").click();
  await expect(alerts(page)).toBeVisible();
  await button(page, "Try again").click();
  await expect(genreNames(page).first()).toHaveText("Stories");
  await expect(button(page, "Move Stories up")).toBeFocused();

  await button(page, "Delete Manga").click();
  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await confirm(page).first().click();
  await expect(dialog(page).locator("[role='alert']")).toBeVisible();
  await button(page, "Try again").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(button(page, "Delete Manga")).toHaveCount(0);
});

test("names are counted as 1 to 120 characters, emoji as one", async ({ page }) => {
  await open(page);
  const sent = changes(page);
  await button(page, "Rename Fiction").click();
  const name = field(page, "New name of the genre");

  await name.fill("   ");
  await name.press("Enter");
  await expect(name).toHaveAccessibleDescription("Type a name.");
  for (const length of [121, 1000]) {
    await name.fill("x".repeat(length));
    await name.press("Enter");
    await expect(name).toHaveAccessibleDescription(`A name has at most 120 characters. This one has ${length}.`);
    await expect(name).toHaveValue("x".repeat(length));
  }
  expect(sent).toHaveLength(0);

  // 120 code points, which are 180 in JavaScript's count. The accent is typed as two and sent as one.
  const long = "📚é".repeat(60);
  await name.fill(long.normalize("NFD"));
  await name.press("Enter");
  await expect(genreNames(page).nth(1)).toHaveText(long);
  await expectNoSidewaysScroll(page);
});

test("a list that could not be loaded can be loaded later", async ({ page }) => {
  await signIn(page);
  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await page.goto("/genres");
  await expect(page.getByText("The genres could not be loaded.")).toBeVisible();
  await button(page, "Load the genres").click();
  await expect(genreNames(page)).toHaveText(START);
});
