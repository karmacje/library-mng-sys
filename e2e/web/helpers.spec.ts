// The helpers that every browser test builds on, and the working parts of the shared code.
import { newBatch, newRow } from "../../lib/batch";
import { DB_NAME } from "../../lib/drafts";
import { aiCalls, allowConsole, expect, OWNER_ID, queueAi, seedBatch, signIn, startDemo, test, testBoth } from "./helpers";

const read = (page: import("@playwright/test").Page, store: string, key: string[]) =>
  page.evaluate(
    async ([name, store, ...key]) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
      });
      const value = await new Promise<any>((resolve) => {
        const request = db.transaction(store).objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return value instanceof Blob ? { type: value.type, size: value.size } : value;
    },
    [DB_NAME, store, ...key],
  );

testBoth("owner and demo open the app without the sign-in screen", async ({ page }) => {
  await signIn(page);
  await page.goto("/scan");
  await expect(page.getByRole("link", { name: "Genres" })).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await startDemo(page);
  await page.goto("/scan");
  await expect(page.getByRole("heading", { name: "Scan" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Genres" })).toHaveCount(0);
});

test("a stored batch is loaded, loses a genre that is gone, and is stored again", async ({ page, photo }) => {
  const batch = { ...newBatch(), phase: "review" as const };
  batch.rows = [newRow({ title: "First", subgenreId: "gone", sorted: true }), newRow({ title: "Second" })];
  const key = `owner:${OWNER_ID}`;
  await signIn(page);
  await seedBatch(page, batch, [await photo({ width: 300, height: 400 })]);
  for (const { coverId } of batch.rows) {
    expect(await read(page, "covers", [key, coverId])).toMatchObject({ type: "image/jpeg" });
  }

  await page.goto("/scan");
  const stored = () => read(page, "batches", [key, "current"]);
  await expect.poll(async () => (await stored()).rows[0]).toMatchObject({ subgenreId: null, check: ["genre"] });
  expect(await stored()).toMatchObject({ id: batch.id, phase: "review", rows: [{ title: "First" }, batch.rows[1]] });
});

test("photos have the right size, type and direction", async ({ page, photo }) => {
  const size = async (options: Parameters<typeof photo>[0]) => {
    const { mimeType, buffer } = await photo(options);
    return page.evaluate(
      async ([type, data]) => {
        const blob = await (await fetch(`data:${type};base64,${data}`)).blob();
        const { width, height } = await createImageBitmap(blob, { imageOrientation: "from-image" });
        return [width, height];
      },
      [mimeType, buffer.toString("base64")],
    );
  };
  expect(await size({ width: 400, height: 300 })).toEqual([400, 300]);
  expect(await size({ width: 400, height: 300, orientation: 6 })).toEqual([300, 400]);
  expect(await size({ type: "image/png", transparent: true })).toEqual([600, 800]);
  expect((await photo({ type: "image/webp" })).buffer.subarray(8, 12).toString()).toBe("WEBP");
  expect((await photo({ width: 1200, height: 1200, noise: true })).buffer.length).toBeGreaterThan(600 * 1024);
});

test("the fake AI counts its calls", async ({ request }) => {
  await queueAi(request, { error: "timeout" }, { rows: [{}] });
  expect(await aiCalls(request)).toBe(0);
});

test.describe("the guard", () => {
  test.fail();

  test("fails on a request to another host", async ({ page }) => {
    await page.route("**/*", (route) => route.fulfill({ body: "ok" }));
    await page.goto("http://example.com/");
  });

  test("fails on an unexpected console error", async ({ page }) => {
    allowConsole(page, /another error/);
    await page.evaluate(() => console.error("oops"));
  });

  test("fails on an uncaught error", async ({ page }) => {
    await page.evaluate(() => void setTimeout(() => { throw new Error("oops"); }));
    await page.waitForTimeout(100);
  });
});
