import type { Page, Route } from "@playwright/test";

import { newBatch, newRow } from "../../lib/batch";
import { SESSION_KEY } from "../../lib/session";
import {
  alerts,
  allowConsole,
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  failApi,
  mockAuth,
  OWNER_ID,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const TOKEN = "**/auth/v1/token*";
const TAXONOMY = "**/api/taxonomy";
const OTHER_ID = "00000000-0000-4000-8000-0000000000b2";

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const form = (page: Page) => page.getByRole("dialog", { name: "Sign in" });

/** Fills in the form that is open, and sends it. */
async function send(page: Page, password = "right password") {
  await form(page).getByLabel("Email").fill("owner@example.test");
  await form(page).getByLabel("Password").fill(password);
  await form(page).getByRole("button", { name: "Sign in", exact: true }).click();
}

/** Supabase refuses, as it really answers. */
const refuse = (status: number, error_code: string) => (route: Route) =>
  route.fulfill({ status, json: { code: status, error_code, msg: "Words of Supabase" } });

/** The stored token is too old, and Supabase does not renew it any more. Signing in with a password works. */
async function expire(page: Page) {
  allowConsole(page, /status of 400/);
  await page.evaluate((key) => {
    const session = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...session, expires_at: 1 }));
  }, SESSION_KEY);
  await page.route(/\/auth\/v1\/token\?grant_type=refresh_token/, refuse(400, "refresh_token_not_found"));
}

/**
 * Opens `/scan`, and the session ends by itself while the page is open. Returns the list of the `/api` requests
 * sent from then on, which keeps growing.
 */
async function openAndExpire(page: Page) {
  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await page.goto("/scan");
  await expect(button(page, "Try again")).toBeVisible();
  await expire(page);
  const sent = apiRequests(page);
  await button(page, "Try again").click();
  await expect(alerts(page)).toContainText("You are signed out.");
  expect(await stored(page)).toBeNull();
  return sent;
}

function apiRequests(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => void (request.url().includes("/api/") && sent.push(request.url())));
  return sent;
}

const batch = () => ({ ...newBatch(), phase: "review" as const, rows: [newRow({ read: "ok", title: "Kept book" })] });

/** Everything in IndexedDB, by owner: `["owner:… current", …]`, and how many photos. */
const drafts = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("lkks");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const keys = (store: string) =>
      new Promise<string[]>((resolve) => {
        const request = db.transaction(store).objectStore(store).getAllKeys();
        request.onsuccess = () => resolve(request.result.map((key) => (key as string[]).join(" ")));
      });
    const found = { batches: await keys("batches"), photos: (await keys("covers")).length };
    db.close();
    return found;
  });

const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), SESSION_KEY);

testBoth("stays signed in", async ({ page }) => {
  await mockAuth(page);
  await page.goto("/");
  await expectNoSidewaysScroll(page);
  await button(page, "Sign in").click();
  await send(page);
  await expect(page).toHaveURL("/scan");
  await expect(button(page, "Sign out")).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL("/scan");
  await expect(button(page, "Sign out")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL("/scan");
  await expect(alerts(page)).toHaveCount(0);
});

test("sign-in errors", async ({ page }) => {
  allowConsole(page, /status of (400|429|503)|ERR_INTERNET_DISCONNECTED/);
  await page.goto("/");
  await button(page, "Sign in").click();
  const error = form(page).getByRole("alert");

  for (const [answer, words] of [
    [refuse(400, "invalid_credentials"), "The email or password is wrong."],
    // Only a right password gets these two. They must not look different.
    [refuse(400, "email_not_confirmed"), "The email or password is wrong."],
    [refuse(403, "user_banned"), "The email or password is wrong."],
    [refuse(429, "over_request_rate_limit"), "Too many tries."],
    [(route: Route) => route.abort("internetdisconnected"), "There is no connection."],
    [(route: Route) => route.fulfill({ status: 503, body: "down" }), "The server could not be reached."],
  ] as const) {
    allowConsole(page, /status of 403/);
    await page.route(TOKEN, answer);
    await send(page, "a password");
    await expect(error).toContainText(words);
    await expect(error).not.toContainText("Supabase");
    await expect(form(page).getByLabel("Email")).toHaveValue("owner@example.test");
    await page.unroute(TOKEN);
  }
  expect(await stored(page)).toBeNull();

  // The password was right, but the backend cannot be reached: nobody is signed in, and trying again works.
  await mockAuth(page);
  await failApi(page, TAXONOMY, "database_unavailable", { times: 1 });
  await send(page);
  await expect(error).toContainText("The library could not be reached.");
  expect(await stored(page)).toBeNull();
  await expect(page).toHaveURL("/");
  await send(page);
  await expect(page).toHaveURL("/scan");
});

test("a stored session that has grown old is renewed", async ({ page }) => {
  await mockAuth(page);
  await page.goto("/");
  await button(page, "Sign in").click();
  await send(page);
  await expect(button(page, "Sign out")).toBeVisible();

  await page.evaluate((key) => {
    const session = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...session, expires_at: 1 }));
  }, SESSION_KEY);
  const renewal = page.waitForRequest(/grant_type=refresh_token/);
  const list = page.waitForRequest(TAXONOMY);
  await page.reload();
  expect((await renewal).postDataJSON()).toEqual({ refresh_token: "owner-refresh-token" });
  expect((await list).headers().authorization).toBe("Bearer owner-token");
  await expect(button(page, "Sign out")).toBeVisible();
  await expect(alerts(page)).toHaveCount(0);
  expect(JSON.parse((await stored(page))!).expires_at).toBeGreaterThan(Date.now() / 1000);
});

test("not the owner", async ({ page }) => {
  await mockAuth(page);
  const ended: string[] = [];
  page.on("request", (sent) => void (sent.url().includes("/logout") && ended.push(sent.url())));
  await failApi(page, TAXONOMY, "unauthenticated", { status: 403 });
  await page.goto("/");
  await button(page, "Sign in").click();
  await send(page);
  await expect(form(page).getByRole("alert")).toContainText("This account is not the owner.");
  await expect(page).toHaveURL("/");
  expect(await stored(page)).toBeNull();
  await expect.poll(() => ended).toHaveLength(1);
  expect(ended[0]).toContain("scope=local");

  await page.reload();
  await expect(button(page, "Sign in")).toBeVisible();
  await expect(page).toHaveURL("/");
});

test("an account that is not confirmed is never stored or shown in another tab", async ({ page, context }) => {
  const other = await context.newPage();
  await startDemo(other);
  await other.goto("/scan");
  await expect(button(other, "Leave demo")).toBeVisible();

  await mockAuth(page);
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  allowConsole(page, /status of 403/);
  const error = { code: "unauthenticated", message: "No.", action: "sign_in" };
  await page.route(TAXONOMY, async (route) => {
    // Also from the demo, the account's own token is what gets confirmed.
    expect(route.request().headers().authorization).toBe("Bearer owner-token");
    await held;
    await route.fulfill({ status: 403, json: { request_id: OWNER_ID, error } });
  });
  await page.goto("/");
  await button(page, "Sign in").click();
  const asked = page.waitForRequest(TAXONOMY);
  await send(page);
  await asked;
  expect(await stored(page)).toBeNull(); // closing the page now leaves nobody signed in
  answer();
  await expect(form(page).getByRole("alert")).toContainText("This account is not the owner.");
  expect(await stored(page)).toBeNull();
  await expect(button(other, "Leave demo")).toBeVisible();
  await other.reload();
  await expect(button(other, "Leave demo")).toBeVisible();

  // The owner is confirmed: the other tab follows.
  await page.unroute(TAXONOMY);
  await send(page);
  await expect(button(page, "Sign out")).toBeVisible();
  await expect(button(other, "Sign out")).toBeVisible();
});

test("expiry keeps the batch", async ({ page }) => {
  await signIn(page);
  await seedBatch(page, { ...batch(), phase: "collecting" });
  await openAndExpire(page);
  expect(await drafts(page)).toEqual({ batches: [`owner:${OWNER_ID} current`], photos: 1 });

  // In the same page: nothing is loaded anew.
  await page.evaluate(() => Object.assign(window, { same: true }));
  await button(page, "Sign in").click();
  await send(page);
  await expect(alerts(page)).toHaveCount(0);
  await expect(page).toHaveURL("/scan");
  expect(await page.evaluate(() => "same" in window)).toBe(true);
  await expect(page.getByRole("img", { name: "Cover 1" })).toBeVisible();
  expect(await drafts(page)).toEqual({ batches: [`owner:${OWNER_ID} current`], photos: 1 });

  // The same when the session turns out to be too old while the page is opened.
  await expire(page);
  await page.goto("/scan");
  await expect(page).toHaveURL("/");
  await button(page, "Sign in").click();
  await send(page);
  await expect(page).toHaveURL("/scan");
  expect(await drafts(page)).toEqual({ batches: [`owner:${OWNER_ID} current`], photos: 1 });
  await button(page, "Sign out").click();
  await expect(page.getByRole("dialog")).toContainText("Your batch is not saved yet.");
});

test("sign out clears the batch", async ({ page, context }) => {
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  const question = page.getByRole("dialog", { name: "Sign out and delete the batch?" });

  for (const offline of [false, true]) {
    await signIn(page);
    await seedBatch(page, batch());
    await seedBatch(page, { ...batch(), phase: "collecting" }, [], "next");
    await page.goto("/scan");
    await button(page, "Sign out").click();
    await button(page, "Cancel").click();
    await expect(question).toHaveCount(0);
    expect((await drafts(page)).photos).toBe(2);

    if (offline) {
      // Without a connection a renewal gets no answer, and Supabase keeps trying for half a minute.
      await expire(page);
      await page.route(/grant_type=refresh_token/, (route) => route.abort("internetdisconnected"));
    }
    await context.setOffline(offline);
    await button(page, "Sign out").click();
    await question.getByRole("button", { name: "Sign out and delete" }).click();
    await expect(button(page, "Try demo")).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    if (!offline) await expect(page).toHaveURL("/");
    await context.setOffline(false);
    expect(await stored(page)).toBeNull();
    expect(await drafts(page)).toEqual({ batches: [], photos: 0 });
  }
});

test("sign out from a second tab deletes the batch and closes the first", async ({ page, context }) => {
  await signIn(page);
  await seedBatch(page, { ...batch(), phase: "collecting" });
  await page.goto("/scan");
  await expect(page.getByRole("img", { name: "Cover 1" })).toBeVisible();
  const other = await context.newPage();
  await mockAuth(other);
  await other.goto("/scan");
  await expect(other.getByText("This batch is open in another tab.")).toBeVisible();

  await button(other, "Sign out").click();
  await button(other, "Sign out and delete").click();
  await expect(button(other, "Try demo")).toBeVisible();
  await expect(button(page, "Try demo")).toBeVisible();
  expect(await drafts(other)).toEqual({ batches: [], photos: 0 });
});

test("sign out while photos are being added leaves nothing behind", async ({ page, photo }) => {
  await signIn(page);
  await page.goto("/scan");
  const large = await photo({ width: 1500, height: 2000, noise: true });
  await page.locator('input[type="file"]').setInputFiles(Array.from({ length: 8 }, () => large));
  await expect(page.getByRole("img", { name: "Cover 1" })).toBeVisible();
  await button(page, "Sign out").click();
  await button(page, "Sign out and delete").click();
  await expect(button(page, "Try demo")).toBeVisible();
  await page.waitForTimeout(2000); // long enough for another photo to be stored, if adding went on
  expect(await drafts(page)).toEqual({ batches: [], photos: 0 });
});

test("sign out asks before the first chosen photo is stored", async ({ page, photo }) => {
  // The photo cannot be prepared until the test says so.
  await page.addInitScript(() => {
    const read = window.createImageBitmap.bind(window);
    const held = new Promise<void>((release) => Object.assign(window, { release }));
    window.createImageBitmap = (async (...args: Parameters<typeof read>) => {
      await held;
      return read(...args);
    }) as typeof read;
  });
  await signIn(page);
  await page.goto("/scan");
  await page.locator('input[type="file"]').setInputFiles(await photo());
  await expect(page.getByText("Adding 1 of 1")).toBeVisible();
  expect(await drafts(page)).toMatchObject({ photos: 0 });

  await button(page, "Sign out").click();
  await expect(page.getByRole("dialog")).toContainText("Your batch is not saved yet.");
  await button(page, "Cancel").click();
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await expect(page.getByRole("img", { name: "Cover 1" })).toBeVisible();
});

test("sign out asks when only the next batch has books", async ({ page }) => {
  await signIn(page);
  await seedBatch(page, newBatch());
  await seedBatch(page, { ...batch(), phase: "collecting" }, [], "next");
  await page.goto("/scan");
  await button(page, "Sign out").click();
  await expect(page.getByRole("dialog")).toContainText("Your batch is not saved yet.");
});

test("sign out without a batch does not ask", async ({ page }) => {
  await signIn(page);
  await page.goto("/catalog");
  await button(page, "Sign out").dblclick();
  await expect(page).toHaveURL("/");
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

test("the demo can be tried after signing out without a connection", async ({ page, context }) => {
  await signIn(page);
  await page.goto("/catalog");
  await expect(button(page, "Sign out")).toBeVisible();
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  await context.setOffline(true);
  await button(page, "Sign out").click();
  await button(page, "Try demo").click();
  await expect(button(page, "Leave demo")).toBeVisible();
});

test("sign out also ends the other tabs", async ({ page, context }) => {
  await signIn(page);
  await page.goto("/catalog");
  const other = await context.newPage();
  await mockAuth(other);
  await other.goto("/catalog");
  await expect(button(other, "Sign out")).toBeVisible();
  await button(page, "Sign out").click();
  await expect(other).toHaveURL("/");
});

test("no silent demo", async ({ page }) => {
  await startDemo(page); // used before the owner signed in
  await signIn(page);
  // The refused request is the first that could have gone out as a demo request.
  const sent = await openAndExpire(page);
  for (const name of ["Catalog", "Genres", "Scan"]) {
    await page.getByRole("navigation").getByRole("link", { name }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  }
  await expect(button(page, "Sign out")).toBeVisible();
  await page.reload(); // the session is gone now: the welcome page, not the demo
  await expect(page).toHaveURL("/");
  await expect(button(page, "Try demo")).toBeVisible();
  expect(sent).toEqual([]);
});

test("another account sees nothing of the first", async ({ page }) => {
  await signIn(page);
  await seedBatch(page, batch());
  await openAndExpire(page);

  await page.route(/\/auth\/v1\/token\?grant_type=password/, (route) =>
    route.fulfill({
      json: {
        access_token: "owner-token",
        refresh_token: "other-refresh-token",
        token_type: "bearer",
        expires_in: 3600,
        user: { id: OTHER_ID, aud: "authenticated", email: "other@example.test" },
      },
    }),
  );
  const lists: string[] = [];
  page.on("request", (request) => void (request.url().endsWith("/api/taxonomy") && lists.push(request.url())));
  await button(page, "Sign in").click();
  await send(page);
  await expect(alerts(page)).toHaveCount(0);
  await expect.poll(() => lists.length).toBe(2); // one to confirm the account, one for its own genre list
  await button(page, "Sign out").click();
  await expect(page).toHaveURL("/"); // it has no batch, so nothing is asked
  expect(await drafts(page)).toEqual({ batches: [`owner:${OWNER_ID} current`], photos: 1 });
});

test("a double tap or a second Enter sends the password once", async ({ page }) => {
  await mockAuth(page);
  let tries = 0;
  await page.route(TOKEN, async (route) => {
    tries++;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fallback();
  });
  for (const twice of [
    () => form(page).getByRole("button", { name: "Sign in", exact: true }).dblclick(),
    async () => {
      await form(page).getByLabel("Password").press("Enter");
      await page.keyboard.press("Enter");
    },
  ]) {
    tries = 0;
    await page.goto("/");
    await button(page, "Sign in").click();
    await form(page).getByLabel("Email").fill("owner@example.test");
    await form(page).getByLabel("Password").fill("right password");
    await twice();
    await expect(page).toHaveURL("/scan");
    expect(tries).toBe(1);
    await button(page, "Sign out").click();
    await expect(page).toHaveURL("/");
  }
});

testBoth("accessible", async ({ page }) => {
  await mockAuth(page);
  await page.goto("/");
  await expectAccessible(page);
  await page.keyboard.press("Tab");
  await expect(button(page, "Sign in")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(form(page).getByLabel("Email")).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect(button(page, "Sign in")).toBeFocused();

  await page.keyboard.press("Enter");
  await page.keyboard.type("owner@example.test");
  await page.keyboard.press("Tab");
  await page.keyboard.type("a wrong password");
  allowConsole(page, /status of 400/);
  await page.route(TOKEN, refuse(400, "invalid_credentials"), { times: 1 });
  await page.keyboard.press("Enter");
  await expect(form(page).getByRole("alert")).toContainText("wrong");
  await expectAccessible(page);

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/scan");
  await expect(button(page, "Sign out")).toBeVisible();
  await expectAccessible(page);
});

test("accessible: the sign-out question and the signed-out message", async ({ page }) => {
  await signIn(page);
  await seedBatch(page, batch());
  await page.goto("/scan");
  await button(page, "Sign out").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button(page, "Sign out")).toBeFocused();

  await openAndExpire(page);
  await expectAccessible(page);
  await button(page, "Sign in").focus();
  await page.keyboard.press("Enter");
  await expect(form(page).getByLabel("Email")).toBeFocused();
  await expectAccessible(page);
});
