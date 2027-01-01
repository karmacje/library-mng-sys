import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { BACKEND, expect, expectNoSidewaysScroll, OWNER, signIn, startDemo, test, testBoth } from "./helpers";

const PAGES = ["/", "/scan", "/catalog", "/genres"];

test("rewrite reaches the backend", async ({ request }) => {
  const through = await request.get("/api/taxonomy", { headers: OWNER });
  expect(through.status()).toBe(200);
  const direct = await request.get(`${BACKEND}/api/taxonomy`, { headers: OWNER });
  const { genres } = await through.json();
  expect(genres.length).toBeGreaterThan(0);
  expect(genres).toEqual((await direct.json()).genres);
});

test("rewrite carries large and slow requests", async ({ request }) => {
  test.setTimeout(90_000);
  const body = Buffer.alloc(4 * 1024 * 1024 - 1, "a");
  const reply = await request.post("/api/__test/slow?seconds=35", {
    data: body,
    headers: { "Content-Type": "application/octet-stream" },
    timeout: 70_000,
  });
  expect(reply.status()).toBe(200);
  expect(await reply.json()).toEqual({ bytes: body.length });
});

test("security headers", async ({ request }) => {
  for (const path of [...PAGES, "/no-such-page"]) {
    const reply = await request.get(path);
    expect(reply.status(), path).toBe(path === "/no-such-page" ? 404 : 200);
    expect(reply.headers(), path).toMatchObject({
      "permissions-policy": "camera=(self), microphone=(), geolocation=()",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "content-security-policy": "frame-ancestors 'none'",
    });
  }
});

test("no mode goes to the welcome page", async ({ page }) => {
  for (const path of ["/scan", "/catalog", "/genres"]) {
    await page.goto(path);
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
  }
});

testBoth("menu and width", async ({ page, isMobile }) => {
  const menu = page.getByRole("navigation", { name: "Menu" });
  const widths = isMobile ? [390, 360] : [1280];

  for (const owner of [true, false]) {
    await page.evaluate(() => localStorage.clear()).catch(() => {}); // nothing to clear before the first page
    await (owner ? signIn : startDemo)(page);
    const names = owner ? ["Catalog", "Genres", "Scan"] : ["Catalog", "Scan"];

    for (const width of widths) {
      await page.setViewportSize({ width, height: page.viewportSize()!.height });
      await page.goto("/scan");
      await expect(menu.getByRole("link")).toHaveCount(names.length);

      for (const name of names) {
        await menu.getByRole("link", { name }).click();
        await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
        await expect(menu.locator('[aria-current="page"]')).toHaveText(name);
        await expectNoSidewaysScroll(page);

        for (const link of await menu.getByRole("link").all()) {
          const box = (await link.boundingBox())!;
          expect(Math.min(box.width, box.height), "touch target").toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        const scan = (await menu.getByRole("link", { name: "Scan" }).boundingBox())!;
        if (isMobile) expect(Math.abs(scan.x + scan.width / 2 - width / 2), "Scan in the middle").toBeLessThan(2);
        else expect(scan.x + scan.width, "menu at the side").toBeLessThan(width / 4);
      }
    }
  }

  await page.evaluate(() => localStorage.clear());
  await page.goto("/");
  await expectNoSidewaysScroll(page);
});

test("no secrets in the bundle", async ({ request }) => {
  const built = join(dirname(test.info().config.configFile!), "..", ".next", "static");
  const files = readdirSync(built, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
  const served = await Promise.all(PAGES.map(async (path) => (await request.get(path)).text()));
  const browser = [...files, ...served].join("\n");

  // The search works: a value that belongs in the browser is found.
  expect(files.length).toBeGreaterThan(5);
  expect(browser).toContain("test-publishable-key");

  for (const secret of [
    "GEMINI_API_KEY",
    "SUPABASE_SECRET_KEY",
    "DEMO_IP_SALT",
    "marker-gemini-key",
    "marker-supabase-secret",
    "marker-demo-salt",
  ]) {
    expect(browser.includes(secret), secret).toBe(false);
  }
});
