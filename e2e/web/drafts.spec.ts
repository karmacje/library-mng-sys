import type { Page } from "@playwright/test";

import { newBatch, newRow } from "../../lib/batch";
import { DB_NAME } from "../../lib/drafts";
import { expect, OWNER_ID, type Photo, seedBatch, signIn, test } from "./helpers";

const KEY = `owner:${OWNER_ID}`;

const covers = (page: Page) => page.getByRole("img", { name: /^Cover \d+$/ });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const upload = (page: Page, files: Photo[]) => page.locator("input[type=file]").setInputFiles(files);
/** The widths of the photos shown, which tell the test covers apart. */
const shown = (page: Page) =>
  covers(page).evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth));

/** The IDs of the stored rows. */
const storedRows = (page: Page) =>
  page.evaluate(
    async ([name, key]) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
      });
      const batch = await new Promise<any>((resolve) => {
        const request = db.transaction("batches").objectStore("batches").get([key, "current"]);
        request.onsuccess = () => resolve(request.result);
      });
      db.close();
      return (batch?.rows ?? []).map((row: { id: string }) => row.id) as string[];
    },
    [DB_NAME, KEY],
  );

test("reload keeps photos", async ({ page, photo }) => {
  await signIn(page);
  await page.goto("/scan");
  const files: Photo[] = [];
  const wanted = Array.from({ length: 30 }, (_, n) => 100 + n);
  for (const width of wanted) files.push(await photo({ width, height: 160, text: `${width}` }));
  await upload(page, files);
  await expect(page.getByText("30/30 covers. This batch is full.")).toBeVisible();
  const ids = await storedRows(page);

  await page.reload();
  await expect(covers(page)).toHaveCount(30);
  await expect.poll(() => shown(page)).toEqual(wanted);
  expect(await storedRows(page)).toEqual(ids);
});

/** Clicks the button and leaves in the same moment: IndexedDB has no time to write. */
const removeAndReload = (page: Page, name: string) =>
  page.evaluate((name) => {
    document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!.click();
    location.reload();
  }, name);

test("last change is kept", async ({ page }) => {
  await signIn(page);
  const batch = { ...newBatch(), rows: ["a", "b", "c", "d"].map((title) => newRow({ title })) };
  const ids = batch.rows.map((row) => row.id);
  await seedBatch(page, batch);
  await page.goto("/scan");
  await expect(covers(page)).toHaveCount(4);

  await Promise.all([page.waitForEvent("load"), removeAndReload(page, "Remove cover 2")]);
  await expect(covers(page)).toHaveCount(3);
  await expect.poll(() => storedRows(page)).toEqual([ids[0], ids[2], ids[3]]);

  // The tab is closed right after the change.
  await page.evaluate(() => document.querySelector<HTMLElement>('[aria-label="Remove cover 1"]')!.click());
  await page.close({ runBeforeUnload: true });
  const again = await page.context().newPage();
  await again.goto("/scan");
  await expect(covers(again)).toHaveCount(2);
  await expect.poll(() => storedRows(again)).toEqual([ids[2], ids[3]]);

  // A page that closes before IndexedDB has written: here the write never works.
  await again.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("closing", "AbortError");
    };
  });
  await Promise.all([again.waitForEvent("load"), removeAndReload(again, "Remove cover 1")]);
  await expect(covers(again)).toHaveCount(1);
  await expect.poll(() => storedRows(again)).toEqual([ids[3]]);
});

test("second tab", async ({ page, photo }) => {
  await signIn(page);
  await page.goto("/scan");
  await upload(page, [await photo({ width: 300, height: 400 })]);
  await expect(covers(page)).toHaveCount(1);

  const second = await page.context().newPage();
  await second.goto("/scan");
  await expect(second.getByText("This batch is open in another tab.")).toBeVisible();
  for (const name of ["Camera", "Upload", "Retake cover 1", "Remove cover 1"]) {
    await expect(button(second, name)).toHaveCount(0);
  }
  await expect(second.locator("input[type=file]")).toHaveCount(0);

  // The first tab goes on, and the second one takes all of it over when the first is closed.
  await upload(page, [await photo({ width: 310, height: 400 })]);
  await expect(covers(page)).toHaveCount(2);
  const ids = await storedRows(page);
  await page.close();
  await expect.poll(() => shown(second)).toEqual([300, 310]);
  await expect(second.getByText("another tab")).toHaveCount(0);
  expect(await storedRows(second)).toEqual(ids);
  await upload(second, [await photo({ width: 320, height: 400 })]);
  await expect.poll(() => shown(second)).toEqual([300, 310, 320]);
});
