import type { Page } from "@playwright/test";

import { alerts, allowConsole, expect, failApi, signIn, startDemo, test, testBoth } from "./helpers";

const TAXONOMY = "**/api/taxonomy";
const GONE = "The library could not be reached.";

const openMenu = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name }).click();

/** Presses Tab until the button has the focus. */
async function tabTo(page: Page, name: string) {
  const button = page.getByRole("button", { name });
  for (let presses = 0; presses < 20; presses++) {
    await page.keyboard.press("Tab");
    if (await button.evaluate((element) => element === document.activeElement)) break;
  }
  await expect(button).toBeFocused();
  await expect(button).not.toHaveCSS("outline-style", "none");
}

testBoth("notice stays until handled", async ({ page }) => {
  const again = page.getByRole("button", { name: "Try again" });
  await signIn(page);
  await failApi(page, TAXONOMY, "database_unavailable");

  await page.goto("/scan");
  await expect(alerts(page)).toHaveText(new RegExp(`${GONE} Your batch is kept. Try again.`));
  await page.waitForTimeout(6000);
  await expect(alerts(page)).toBeVisible();

  await openMenu(page, "Catalog");
  await expect(alerts(page)).toContainText(GONE);
  await expect(alerts(page)).not.toContainText("batch");
  await openMenu(page, "Genres");
  await expect(alerts(page)).toContainText(GONE);

  await page.getByRole("button", { name: "Close message" }).click();
  await expect(alerts(page)).toHaveCount(0);

  await page.reload();
  await again.click(); // fails again
  await expect(alerts(page)).toContainText(GONE);
  await expect(again).toBeEnabled();

  // A double tap sends one request.
  let sent = 0;
  await page.unroute(TAXONOMY);
  await page.route(TAXONOMY, async (route) => {
    sent++;
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await again.dblclick();
  await expect(alerts(page)).toHaveCount(0);
  expect(sent).toBe(1);
});

test("a notice works with the keyboard only", async ({ page }) => {
  await signIn(page);
  await failApi(page, TAXONOMY, "database_unavailable", { times: 2 });
  await page.goto("/catalog");
  await expect(alerts(page)).toBeVisible();

  await tabTo(page, "Try again");
  await page.keyboard.press("Enter"); // fails again
  await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled(); // it was off while it ran
  await expect(alerts(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeFocused();
  await page.keyboard.press("Space"); // works
  await expect(alerts(page)).toHaveCount(0);

  await failApi(page, TAXONOMY, "internal_error", { times: 1 });
  await page.reload();
  await expect(alerts(page)).toBeVisible();
  await tabTo(page, "Close message");
  await page.keyboard.press("Enter");
  await expect(alerts(page)).toHaveCount(0);
});

test("no connection is said in words, and trying again works", async ({ page }) => {
  await signIn(page);
  allowConsole(page, /ERR_INTERNET_DISCONNECTED/);
  await page.route(TAXONOMY, (route) => route.abort("internetdisconnected"), { times: 1 });
  await page.goto("/catalog");
  await expect(alerts(page)).toContainText("There is no connection.");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(alerts(page)).toHaveCount(0);
});

test("the button follows the kind of error", async ({ page }) => {
  await signIn(page);
  for (const [code, words, button] of [
    ["not_found", "That item no longer exists.", "Refresh"],
    ["unauthenticated", "You are signed out.", "Sign in"],
    ["quota_exhausted", "Today's free AI limit is used up. Try again in 1 minute.", null],
    ["not_configured", "Check the server's keys.", null],
  ] as const) {
    await failApi(page, TAXONOMY, code);
    await page.goto("/catalog");
    await expect(alerts(page)).toContainText(words);
    const buttons = alerts(page).getByRole("button").filter({ hasNotText: /^$/ });
    await expect(buttons).toHaveText(button ? [button] : []);
    await page.unroute(TAXONOMY);
  }
});

test("the demo does not talk about the server's keys", async ({ page }) => {
  await startDemo(page);
  await failApi(page, TAXONOMY, "not_configured");
  await page.goto("/catalog");
  await expect(alerts(page)).toContainText("The demo is not available right now.");
  await expect(alerts(page)).not.toContainText("key");
});
