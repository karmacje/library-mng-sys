import type { Page, Request, Route } from "@playwright/test";

import { type Batch, newBatch, newRow, type Row } from "../../lib/batch";
import {
  aiCalls,
  alerts,
  allowConsole,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  OWNER_ID,
  type Photo,
  queueAi,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const OWNER_KEY = `owner:${OWNER_ID}`;

const section = (page: Page) => page.getByRole("region", { name: "Scan", exact: true });
const button = (page: Page, name: string) => section(page).getByRole("button", { name, exact: true });
const status = (page: Page) => section(page).getByRole("status");
/** Also when nothing of the scan is to be seen any more. */
const finished = (page: Page) => page.getByRole("status").filter({ hasText: "The scan is finished." });

const rows = (count: number, values: Partial<Row> = {}) => Array.from({ length: count }, () => newRow(values));
const ids = (list: { id: string }[]) => list.map((row) => row.id);

/** Signs in, stores a batch with these rows and opens the scan page. */
async function open(page: Page, list: Row[], values: Partial<Batch> = {}) {
  await signIn(page);
  await seedBatch(page, { ...newBatch(), ...values, rows: list });
  await page.goto("/scan");
}

/** The stored batch. It is written a moment after a change: poll. */
function stored(page: Page, ownerKey = OWNER_KEY, slot: "current" | "next" = "current"): Promise<Batch | undefined> {
  return page.evaluate(async ([ownerKey, slot]) => {
    const last = localStorage.getItem(`lkks-last:${ownerKey}`);
    if (last) return JSON.parse(last)[slot] ?? undefined;
    const db = await new Promise<IDBDatabase>((resolve) => {
      indexedDB.open("lkks").onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result);
    });
    const batch = await new Promise((resolve) => {
      const request = db.transaction("batches").objectStore("batches").get([ownerKey, slot]);
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return batch as Batch | undefined;
  }, [ownerKey, slot]);
}

type Sent = { request_id: string; items: { id: string; title?: string }[] };
const body = (request: Request) => request.postDataJSON() as Sent;

/** Every extract and classify request, as it leaves the page. */
function sent(page: Page) {
  const requests: Request[] = [];
  page.on("request", (request) => {
    if (/\/api\/(extract|classify)$/.test(request.url())) requests.push(request);
  });
  return requests;
}

/** Keeps requests to `url` in the browser until they are let through: `await held.next()`. */
async function hold(page: Page, url: string) {
  const waiting: Route[] = [];
  await page.route(url, (route) => void waiting.push(route));
  const first = async () => {
    await expect.poll(() => waiting.length, { message: `a request to ${url}` }).toBeGreaterThan(0);
    return waiting.shift()!;
  };
  return { waiting, first, next: async () => (await first()).continue() };
}

/** Chooses files with the real **Upload** button of the covers card. */
async function upload(page: Page, files: Photo[]) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload", exact: true }).click(),
  ]);
  await chooser.setFiles(files);
}

const EXTRACT = "**/api/extract";

test("thirty covers", async ({ page, request }) => {
  const list = rows(30);
  await open(page, list);
  // The start and the end of every request, to see that they never overlap.
  const order: string[] = [];
  const name = (url: string) => url.match(/\/api\/(extract|classify)$/)?.[1];
  page.on("request", (r) => void (name(r.url()) && order.push(`${name(r.url())} sent`)));
  page.on("requestfinished", (r) => void (name(r.url()) && order.push(`${name(r.url())} answered`)));
  const requests = sent(page);

  await button(page, "Scan").click();
  await expect(finished(page)).toBeAttached({ timeout: 30_000 });

  const one = (kind: string) => [`${kind} sent`, `${kind} answered`];
  expect(order).toEqual([...Array(5).fill("extract").flatMap(one), ...one("classify")]);
  expect(requests.map((r) => body(r).items.length)).toEqual([6, 6, 6, 6, 6, 30]);
  expect(requests.slice(0, 5).flatMap((r) => ids(body(r).items))).toEqual(ids(list));
  expect(ids(body(requests[5]).items)).toEqual(ids(list));
  expect(new Set(requests.map((r) => body(r).request_id)).size).toBe(6);
  expect(await aiCalls(request)).toBe(6);
  await expect.poll(async () => (await stored(page))?.job).toBeNull();
  const batch = (await stored(page))!;
  expect(batch.phase).toBe("review");
  expect(batch.rows.filter((row) => row.read === "ok" && row.sorted && row.subgenreId)).toHaveLength(30);
  await expect(section(page)).toHaveCount(0);
});

testBoth("progress", async ({ page }) => {
  await open(page, rows(8));
  const extract = await hold(page, EXTRACT);
  const classify = await hold(page, "**/api/classify");
  const bar = section(page).getByRole("progressbar", { name: "Scan progress" });

  await button(page, "Scan").click();
  await expect(status(page)).toHaveText("Reading 6 of 8");
  await expect(bar).toHaveJSProperty("value", 0);
  await expect(bar).toHaveJSProperty("max", 14);
  await expect(button(page, "Stop")).toBeInViewport();
  await expectNoSidewaysScroll(page);

  await extract.next();
  await expect(status(page)).toHaveText("Reading 8 of 8");
  await expect(bar).toHaveJSProperty("value", 6);

  await extract.next();
  await expect(status(page)).toHaveText("Sorting 8 books");
  await expect(bar).toHaveJSProperty("value", 8);

  await classify.next();
  await expect(finished(page)).toBeAttached();
  await expect(bar).toHaveCount(0);
});

test("stop and continue", async ({ page }) => {
  const list = rows(13);
  await open(page, list);
  const requests = sent(page);
  const extract = await hold(page, EXTRACT);

  await button(page, "Scan").click();
  const first = await extract.first();
  await button(page, "Stop").click();
  await expect(button(page, "Stopping…")).toBeDisabled();
  await first.continue();

  await expect(status(page)).toHaveText("7 covers are not read yet.");
  await expect.poll(async () => (await stored(page))?.phase).toBe("review");
  const after = (await stored(page))!;
  expect(after.job).toBeNull();
  expect(after.rows.map((row) => row.read)).toEqual([...Array(6).fill("ok"), ...Array(7).fill("waiting")]);
  expect(requests).toHaveLength(1);

  await page.unroute(EXTRACT);
  await button(page, "Continue scan").click();
  await expect(finished(page)).toBeAttached();
  expect(requests.slice(1).map((r) => body(r).items.length)).toEqual([6, 1, 13]);
  expect(requests.slice(1, 3).flatMap((r) => ids(body(r).items))).toEqual(ids(list.slice(6)));
});

test("Stop during the last group leaves the sorting to Continue scan", async ({ page }) => {
  await open(page, rows(2));
  const requests = sent(page);
  const extract = await hold(page, EXTRACT);
  await button(page, "Scan").click();
  const first = await extract.first();
  await button(page, "Stop").click();
  await first.continue();

  await expect(status(page)).toHaveText("2 books are not sorted yet.");
  expect(requests).toHaveLength(1);
  await button(page, "Continue scan").click();
  await expect(finished(page)).toBeAttached();
  expect(requests.map((r) => new URL(r.url()).pathname)).toEqual(["/api/extract", "/api/classify"]);
});

test("quota keeps results", async ({ page, request }) => {
  await open(page, rows(18));
  const requests = sent(page);
  await queueAi(request, {}, {}, { error: "quota_exhausted", retry_after_seconds: 7200 });
  allowConsole(page, /status of 429/);

  await button(page, "Scan").click();
  await expect(alerts(page)).toContainText(
    /Today's free AI limit is used up\. Your batch is kept\. Try again (tomorrow )?at \d/,
  );
  await expect(status(page)).toHaveText("6 covers are not read yet.");
  await expect(button(page, "Continue scan")).toBeEnabled();
  await expect.poll(async () => (await stored(page))?.job).toBeNull();
  const batch = (await stored(page))!;
  expect(batch.rows.slice(0, 12).filter((row) => row.read === "ok" && row.title)).toHaveLength(12);
  expect(batch.rows.slice(12).map((row) => row.read)).toEqual(Array(6).fill("waiting"));
  expect(requests).toHaveLength(3);
});

test("lost reply", async ({ page, request }) => {
  await open(page, rows(2));
  const requests = sent(page);
  allowConsole(page, /ERR_FAILED/);
  // The backend gets the request and answers it. Only the answer gets lost on its way back.
  await page.route(
    EXTRACT,
    async (route) => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    },
    { times: 1 },
  );

  await button(page, "Scan").click();
  await expect(alerts(page)).toContainText("There is no connection.");
  expect(await aiCalls(request)).toBe(1);

  await button(page, "Continue scan").click();
  await expect(finished(page)).toBeAttached();
  await expect(alerts(page)).toHaveCount(0);
  expect(requests[1].postData()).toBe(requests[0].postData());
  expect(await aiCalls(request)).toBe(2); // the repeated extract was not a call, the classify is
});

test("reload during a scan", async ({ page, request }) => {
  await open(page, rows(14));
  const requests = sent(page);
  // The second group is still being read by the backend when the page is reloaded.
  await queueAi(request, {}, { delay_ms: 2000 });
  await button(page, "Scan").click();
  await expect.poll(() => requests.length).toBe(2);
  await expect.poll(() => aiCalls(request)).toBe(2);

  await page.reload();
  await expect(status(page)).toHaveText("The scan was interrupted. 8 covers are not read yet.");
  await expect(button(page, "Continue scan")).toBeEnabled();
  const batch = (await stored(page))!;
  expect(batch.rows.filter((row) => row.read === "ok" && row.title)).toHaveLength(6);
  expect(requests, "it never starts by itself").toHaveLength(2);

  await page.waitForTimeout(2000); // the backend finishes the group and keeps the answer
  await button(page, "Continue scan").click();
  await expect(finished(page)).toBeAttached();
  expect(requests[2].postData()).toBe(requests[1].postData());
  expect(requests).toHaveLength(5);
  expect(await aiCalls(request)).toBe(4); // three groups and the sorting: none was paid for twice
});

test("bad cover alone", async ({ page, request }) => {
  const list = rows(3);
  await open(page, list);
  const requests = sent(page);
  await queueAi(request, { rows: [{}, { status: "unreadable", title: "", author: "", publisher: "" }, {}] });

  await button(page, "Scan").click();
  await expect(finished(page)).toBeAttached();
  expect(ids(body(requests[1]).items)).toEqual([list[0].id, list[2].id]);
  await expect.poll(async () => (await stored(page))?.job).toBeNull();
  const [first, bad, last] = (await stored(page))!.rows;
  expect(bad).toMatchObject({ read: "unreadable", title: "", check: ["title"], sorted: false });
  for (const row of [first, last]) expect(row).toMatchObject({ read: "ok", sorted: true, check: [] });
});

test("a double tap sends one request", async ({ page }) => {
  await open(page, rows(1));
  const requests = sent(page);
  const extract = await hold(page, EXTRACT);

  await button(page, "Scan").dblclick();
  const first = await extract.first();
  await expect(button(page, "Stop")).toBeEnabled(); // the second tap did not stop it
  await button(page, "Stop").dblclick();
  await first.continue();
  await expect(button(page, "Continue scan")).toBeEnabled();
  expect(requests).toHaveLength(1);

  const classify = await hold(page, "**/api/classify");
  await button(page, "Continue scan").dblclick();
  const second = await classify.first();
  await expect(button(page, "Stop")).toBeEnabled(); // here too
  await second.continue();
  await expect(finished(page)).toBeAttached();
  expect(requests).toHaveLength(2);
});

// A failure that comes at once gives the button its old words back before the second tap.
test("a double tap on Continue scan sends one request when it fails at once", async ({ page }) => {
  await open(page, rows(1), { phase: "review" });
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  const requests = sent(page);
  await page.route(EXTRACT, (route) => route.abort("internetdisconnected"));
  // With the message of an earlier failure on the screen, the button is back in the same place afterwards.
  await button(page, "Continue scan").click();
  await expect(alerts(page)).toBeVisible();
  await expect(button(page, "Continue scan")).toBeEnabled();
  await page.waitForTimeout(600); // the user reads the message, then taps twice

  const box = (await button(page, "Continue scan").boundingBox())!;
  const tap = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await tap();
  await page.waitForTimeout(200); // a slow double tap
  await tap();
  await page.waitForTimeout(1000); // time for a second request to leave
  await expect(alerts(page)).toContainText("There is no connection.");
  expect(requests).toHaveLength(2); // the first failure, and one for the double tap
});

test("rate limited: it counts down and sends the same again", async ({ page, request }) => {
  await open(page, rows(1));
  const requests = sent(page);
  allowConsole(page, /status of 429/);
  await queueAi(request, { error: "rate_limited", retry_after_seconds: 2 });

  await button(page, "Scan").click();
  await expect(status(page)).toContainText("Too many requests at once. This continues by itself. 2 s");
  await expect(status(page)).toContainText("1 s");
  await expect(finished(page)).toBeAttached();
  expect(requests[1].postData()).toBe(requests[0].postData());
});

test("Stop while waiting out rate_limited ends at once", async ({ page, request }) => {
  await open(page, rows(1));
  const requests = sent(page);
  allowConsole(page, /status of 429/);
  await queueAi(request, { error: "rate_limited", retry_after_seconds: 30 });

  await button(page, "Scan").click();
  await expect(status(page)).toContainText("This continues by itself.");
  await button(page, "Stop").click();
  await expect(button(page, "Continue scan")).toBeEnabled({ timeout: 3000 });
  await expect(status(page)).toHaveText("1 cover is not read yet.");
  await expect(alerts(page)).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test("leaving the page during a scan applies nothing until Continue scan", async ({ page, request }) => {
  await open(page, rows(2));
  const requests = sent(page);
  let answer: (() => Promise<void>) | undefined;
  await page.route(
    EXTRACT,
    async (route) => {
      const response = await route.fetch();
      // The page has given this request up by then.
      answer = () => route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );
  await button(page, "Scan").click();
  await expect.poll(() => !!answer).toBe(true);

  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect(page).toHaveURL(/\/catalog/);
  await answer!();
  await page.goBack();

  await expect(status(page)).toHaveText("The scan was interrupted. 2 covers are not read yet.");
  await expect.poll(async () => (await stored(page))?.phase).toBe("review");
  expect((await stored(page))!.rows.map((row) => row.read)).toEqual(["waiting", "waiting"]);
  expect(requests).toHaveLength(1);

  await button(page, "Continue scan").click();
  await expect(finished(page)).toBeAttached();
  expect(requests[1].postData()).toBe(requests[0].postData());
  expect(await aiCalls(request)).toBe(2);
});

test("another person gets nothing of a running scan", async ({ page }) => {
  await open(page, rows(2));
  const requests = sent(page);
  const extract = await hold(page, EXTRACT);
  await button(page, "Scan").click();
  const first = await extract.first();

  // As after signing in as someone else in another tab: Supabase tells this one over its channel.
  const other = "00000000-0000-4000-8000-0000000000b2";
  await page.evaluate((id) => {
    const session = JSON.parse(localStorage.getItem("lkks-session")!);
    session.user.id = id;
    localStorage.setItem("lkks-session", JSON.stringify(session));
    new BroadcastChannel("lkks-session").postMessage({ event: "SIGNED_IN", session });
  }, other);
  await expect(section(page)).toHaveCount(0);
  await first.continue().catch(() => {});
  await page.waitForTimeout(1000); // time in which a late reply could be applied

  await expect(section(page)).toHaveCount(0);
  await expect(alerts(page)).toHaveCount(0);
  expect((await stored(page, `owner:${other}`))?.rows ?? []).toEqual([]);
  const mine = (await stored(page))!;
  expect(mine.rows.map((row) => row.read)).toEqual(["waiting", "waiting"]);
  expect(mine.job?.requestId).toBe(body(requests[0]).request_id);
  expect(requests).toHaveLength(1);
});

test("five demo covers of the largest size are one request", async ({ page, photo }) => {
  const small = await photo({ width: 400, height: 600 });
  // Bytes after the end of a JPEG change nothing in the picture.
  const large = Array.from({ length: 5 }, (_, n) => {
    const buffer = Buffer.alloc(600 * 1024 - 1, n);
    small.buffer.copy(buffer);
    return { ...small, buffer };
  });
  await startDemo(page);
  await seedBatch(page, { ...newBatch(), rows: rows(5) }, large);
  await page.goto("/scan");
  const requests = sent(page);

  await button(page, "Scan").click();
  await expect(finished(page)).toBeAttached({ timeout: 30_000 });
  expect(requests.map((r) => body(r).items.length)).toEqual([5, 5]);
  expect(requests[0].postData()!.length).toBeGreaterThan(3_900_000);
});

test("the scan works with the keyboard only", async ({ page }) => {
  await open(page, rows(7));
  const extract = await hold(page, EXTRACT);
  await expect(button(page, "Scan")).toBeVisible();
  for (let presses = 0; presses < 40; presses++) {
    await page.keyboard.press("Tab");
    if (await button(page, "Scan").evaluate((element) => element === document.activeElement)) break;
  }
  await expect(button(page, "Scan")).toBeFocused();
  await expect(button(page, "Scan")).not.toHaveCSS("outline-style", "none");

  await page.keyboard.press("Enter");
  const first = await extract.first();
  await expect(button(page, "Stop")).toBeFocused();
  await expect(button(page, "Stop")).toBeEnabled();
  await page.keyboard.press("Space");
  await first.continue();

  await expect(button(page, "Continue scan")).toBeFocused();
  await expect(button(page, "Continue scan")).toBeEnabled();
  await page.unroute(EXTRACT);
  await page.keyboard.press("Enter");
  await expect(finished(page)).toBeAttached();
});

test("Scan waits while photos are being added, then reads all of them", async ({ page, photo }) => {
  const files = [await photo({ text: "One" }), await photo({ text: "Two" }), await photo({ text: "Three" })];
  // The first photo is prepared at once, the others when the test says so.
  await page.addInitScript(() => {
    const real = window.createImageBitmap;
    let asked = 0;
    const gate = new Promise((open) => Object.assign(window, { letPhotosThrough: open }));
    window.createImageBitmap = (async (...args: Parameters<typeof real>) => {
      if (++asked > 1) await gate;
      return real(...args);
    }) as typeof real;
  });
  await signIn(page);
  await page.goto("/scan");
  const requests = sent(page);

  await upload(page, files);
  await expect(page.getByText("Adding 2 of 3")).toBeVisible();
  await expect(button(page, "Scan")).toBeDisabled();
  await button(page, "Scan").click({ force: true });
  await page.waitForTimeout(700); // time in which a request would leave
  expect(requests).toHaveLength(0);
  await expect(button(page, "Scan")).toBeDisabled();

  await page.evaluate(() => (window as unknown as { letPhotosThrough: () => void }).letPhotosThrough());
  await button(page, "Scan").click();
  await expect(finished(page)).toBeAttached();
  expect(requests.map((r) => body(r).items.length)).toEqual([3, 3]);
});

test("covers added during a scan are left for the next batch", async ({ page, photo }) => {
  const list = rows(2);
  await open(page, list);
  const requests = sent(page);
  const extract = await hold(page, EXTRACT);
  await button(page, "Scan").click();
  const first = await extract.first();

  await upload(page, [await photo({ text: "Later" })]);
  await expect.poll(async () => (await stored(page, OWNER_KEY, "next"))?.rows.length).toBe(1);
  await first.continue();
  await expect(finished(page)).toBeAttached();

  expect(requests.map((r) => ids(body(r).items))).toEqual([ids(list), ids(list)]);
  await expect.poll(async () => (await stored(page))?.job).toBeNull();
  expect(ids((await stored(page))!.rows)).toEqual(ids(list));
  const [later] = (await stored(page, OWNER_KEY, "next"))!.rows;
  expect(later).toMatchObject({ read: "waiting", title: "", sorted: false });
});

testBoth("the states of a scan are accessible", async ({ page, request }) => {
  await open(page, rows(7));
  await expect(button(page, "Scan")).toBeVisible();
  await expectAccessible(page);

  const extract = await hold(page, EXTRACT);
  await button(page, "Scan").click();
  const first = await extract.first();
  await expect(button(page, "Stop")).toBeEnabled();
  await expectAccessible(page);
  await button(page, "Stop").click();
  await expect(button(page, "Stopping…")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await first.continue();
  await expect(button(page, "Continue scan")).toBeEnabled();
  await expectAccessible(page);

  await page.unroute(EXTRACT);
  await queueAi(request, { error: "internal_error" });
  allowConsole(page, /status of 500/);
  await button(page, "Continue scan").click();
  await expect(alerts(page)).toContainText("Something went wrong. Your batch is kept.");
  await expect(button(page, "Continue scan")).toBeEnabled();
  await expectAccessible(page);
  await expectNoSidewaysScroll(page);
});

