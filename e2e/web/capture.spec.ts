import type { Locator, Page } from "@playwright/test";

import { newBatch, newRow } from "../../lib/batch";
import { DB_NAME } from "../../lib/drafts";
import {
  expect,
  expectAccessible,
  expectNoSidewaysScroll,
  OWNER_ID,
  type Photo,
  seedBatch,
  signIn,
  startDemo,
  test,
  testBoth,
} from "./helpers";

const KEY = `owner:${OWNER_ID}`;

const covers = (page: Page) => page.getByRole("img", { name: /^Cover \d+$/ });
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog");

async function openScan(page: Page) {
  await signIn(page);
  await page.goto("/scan");
  await expect(button(page, "Camera")).toBeVisible();
}

const upload = (page: Page, files: Photo[]) => page.locator("input[type=file]").first().setInputFiles(files);
const file = (name: string, mimeType: string, text = "x") => ({ name, mimeType, buffer: Buffer.from(text) });

/** The stored rows of a batch, each with its stored photo as the browser decodes it. */
function storedCovers(page: Page, slot: "current" | "next" = "current", key = KEY) {
  return page.evaluate(
    async ({ name, key, slot }) => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
      });
      const get = (store: string, id: string) =>
        new Promise<any>((resolve) => {
          const request = db.transaction(store).objectStore(store).get([key, id]);
          request.onsuccess = () => resolve(request.result);
        });
      const batch = await get("batches", slot);
      const found = [];
      for (const row of batch?.rows ?? []) {
        const blob: Blob = await get("covers", row.coverId);
        const picture = await createImageBitmap(blob);
        const { width, height } = picture;
        const canvas = new OffscreenCanvas(width, height);
        const draw = canvas.getContext("2d")!;
        draw.drawImage(picture, 0, 0);
        const at = (x: number, y: number) => [...draw.getImageData(x, y, 1, 1).data.slice(0, 3)];
        found.push({
          id: row.id as string,
          receipt: row.receipt as string,
          type: blob.type,
          size: blob.size,
          width,
          height,
          corners: {
            topLeft: at(5, 5),
            topRight: at(width - 6, 5),
            bottomLeft: at(5, height - 6),
            bottomRight: at(width - 6, height - 6),
          },
        });
      }
      db.close();
      return found;
    },
    { name: DB_NAME, key, slot },
  );
}

const widths = async (page: Page) => (await storedCovers(page)).map((cover) => cover.width);
const photoCount = (page: Page) =>
  page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
    });
    const count = await new Promise<number>((resolve) => {
      const request = db.transaction("covers").objectStore("covers").count();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return count;
  }, DB_NAME);

const isRed = ([r, g, b]: number[]) => r > 200 && g < 60 && b < 60;

testBoth("upload types", async ({ page, photo }) => {
  await openScan(page);
  await expect(page.locator("input[type=file]")).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
  await expect(page.locator("input[type=file]")).toHaveAttribute("multiple", "");
  const long = `${"a very long name 📚 ".repeat(15)}.pdf`;
  const chooser = page.waitForEvent("filechooser");
  await button(page, "Upload").click();
  await (await chooser).setFiles([
    await photo({ width: 300, height: 400, type: "image/jpeg" }),
    await photo({ width: 310, height: 400, type: "image/png" }),
    await photo({ width: 320, height: 400, type: "image/webp" }),
    file("notes.pdf", "application/pdf", "%PDF-1.4"),
    file("broken photo.jpg", "image/jpeg"),
    file(long, "application/pdf"),
  ]);

  await expect(covers(page)).toHaveCount(3);
  const message = page.getByRole("alert").filter({ hasText: "notes.pdf" });
  await expect(message).toContainText("notes.pdf");
  await expect(message).toContainText(`${long}: Use a JPG, PNG or WebP photo.`);
  await expect(message).toContainText("broken photo.jpg: This photo could not be opened.");
  await expect(page.getByText("3/30")).toBeVisible();
  expect((await storedCovers(page)).map(({ type, width }) => [type, width])).toEqual([
    ["image/jpeg", 300],
    ["image/jpeg", 310],
    ["image/jpeg", 320],
  ]);
  await expectNoSidewaysScroll(page);

  await button(page, "Close message").click();
  await expect(message).toHaveCount(0);
});

test("prepared photo", async ({ page, photo }) => {
  await openScan(page);
  await upload(page, [
    await photo({ width: 4000, height: 3000 }),
    await photo({ width: 3000, height: 4000 }),
    await photo({ width: 500, height: 375 }),
    await photo({ width: 400, height: 300, orientation: 6 }),
    await photo({ width: 400, height: 300, orientation: 3 }),
    await photo({ width: 400, height: 300, orientation: 8 }),
    await photo({ width: 600, height: 800, type: "image/png", transparent: true }),
  ]);
  await expect(covers(page)).toHaveCount(7);

  const stored = await storedCovers(page);
  expect(stored.map(({ type }) => type)).toEqual(Array(7).fill("image/jpeg"));
  expect(stored.map(({ width, height }) => [width, height])).toEqual([
    [896, 672],
    [672, 896],
    [500, 375],
    [300, 400],
    [400, 300],
    [300, 400],
    [600, 800],
  ]);
  // The test photos have a red top left corner before the camera's direction is applied.
  const red = stored.map(({ corners }) => Object.entries(corners).filter(([, c]) => isRed(c)).map(([at]) => at));
  expect(red.slice(0, 6)).toEqual([["topLeft"], ["topLeft"], ["topLeft"], ["topRight"], ["bottomRight"], ["bottomLeft"]]);
  for (const channel of stored[6].corners.bottomRight) expect(channel).toBeGreaterThan(250);
});

/** Every JPEG that the page makes has the size given here for its quality. */
function fakeSizes(page: Page, sizes: Record<string, number>) {
  return page.addInitScript((sizes) => {
    const made: number[] = ((window as any).__qualities = []);
    OffscreenCanvas.prototype.convertToBlob = async (options) => {
      made.push(options!.quality!);
      return new Blob([new Uint8Array(sizes[String(options!.quality)])], { type: "image/jpeg" });
    };
  }, sizes);
}
const qualities = (page: Page) => page.evaluate(() => (window as any).__qualities);
const storedSizes = (page: Page) =>
  page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
    });
    const all = await new Promise<Blob[]>((resolve) => {
      const request = db.transaction("covers").objectStore("covers").getAll();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return all.map((blob) => blob.size);
  }, DB_NAME);

test("size limit", async ({ page, photo }) => {
  const limit = 600 * 1024;
  await test.step("a real noisy photo", async () => {
    await openScan(page);
    const large = await photo({ width: 1200, height: 1600, noise: true });
    expect(large.buffer.length).toBeGreaterThan(limit);
    await upload(page, [large]);
    await expect(covers(page)).toHaveCount(1);
    const [size] = await storedSizes(page);
    expect(size).toBeLessThanOrEqual(limit);
  });

  await test.step("too large at 0.8: once more at 0.6", async () => {
    await fakeSizes(page, { "0.8": limit + 1, "0.6": limit });
    await page.reload();
    await upload(page, [await photo()]);
    await expect(page.getByText("2/30")).toBeVisible();
    expect(await qualities(page)).toEqual([0.8, 0.6]);
    expect((await storedSizes(page)).sort((a, b) => a - b).at(-1)).toBe(limit);
  });

  await test.step("still too large: refused", async () => {
    await fakeSizes(page, { "0.8": limit + 2, "0.6": limit + 1 });
    await page.reload();
    await upload(page, [{ ...(await photo()), name: "huge.jpg" }]);
    await expect(page.getByRole("alert").filter({ hasText: "huge.jpg" })).toContainText(
      "huge.jpg: This photo is too large, even after making it smaller.",
    );
    expect(await qualities(page)).toEqual([0.8, 0.6]);
    await expect(page.getByText("2/30")).toBeVisible();
    expect(await storedSizes(page)).toHaveLength(2);
  });
});

test("batch limit", async ({ page, photo }) => {
  const one = await photo({ width: 60, height: 80 });
  const files = (count: number) => Array.from({ length: count }, (_, n) => ({ ...one, name: `${n}.jpg` }));

  await test.step("owner", async () => {
    await openScan(page);
    await upload(page, files(34));
    await expect(page.getByRole("alert").filter({ hasText: "A batch holds" })).toHaveText(
      "A batch holds 30. 4 covers were not added.",
    );
    await expect(covers(page)).toHaveCount(30);
    await expect(page.getByText("30/30 covers. This batch is full.")).toBeVisible();
    await button(page, "Camera").click();
    await expect(page.getByLabel("Camera picture")).toBeVisible();
    await expect(button(dialog(page), "Capture")).toBeDisabled();
    await button(dialog(page), "Done").click();
    await upload(page, files(1));
    await expect(page.getByText("A batch holds 30. 1 cover was not added.")).toBeVisible();
    expect(await storedCovers(page)).toHaveLength(30);
  });

  await test.step("demo", async () => {
    await page.evaluate(() => localStorage.clear());
    await startDemo(page);
    await page.goto("/scan");
    await expect(page.getByText("0/5")).toBeVisible();
    await upload(page, files(7));
    await expect(page.getByText("A batch holds 5. 2 covers were not added.")).toBeVisible();
    await expect(covers(page)).toHaveCount(5);
    await expect(page.getByText("5/5 covers. This batch is full.")).toBeVisible();
  });
});

type Camera = { tracks: MediaStreamTrack[]; asked: number; answer?: () => void };
const camera = () => "__camera";

/** Remembers every track the camera gave. `held`: the answer waits until `answer()`. */
function watchCamera(page: Page, held = false) {
  return page.addInitScript(
    ([name, held]) => {
      const seen: Camera = ((window as any)[name as string] = { tracks: [], asked: 0 });
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        seen.asked++;
        (window as any).__constraints = constraints;
        const stream = await real(constraints);
        if (held) await new Promise<void>((resolve) => (seen.answer = resolve));
        seen.tracks.push(...stream.getTracks());
        return stream;
      };
    },
    [camera(), held] as const,
  );
}
const tracks = (page: Page) =>
  page.evaluate((name) => (window as any)[name].tracks.map((track: MediaStreamTrack) => track.readyState), camera());

async function openCamera(page: Page) {
  await button(page, "Camera").click();
  await expect(button(dialog(page), "Capture")).toBeEnabled();
}

testBoth("camera", async ({ page }) => {
  await watchCamera(page);
  await openScan(page);
  await openCamera(page);
  expect(await page.evaluate(() => (window as any).__constraints.video.facingMode)).toBe("environment");
  await expectAccessible(page);

  await button(dialog(page), "Capture").click();
  await expect(dialog(page).getByText("1/30")).toBeVisible();
  await button(dialog(page), "Capture").dblclick(); // one cover, not two
  await expect(dialog(page).getByText("2/30")).toBeVisible();
  await expect(button(dialog(page), "Capture")).toBeEnabled();
  expect(await tracks(page)).toEqual(["live"]);

  await button(dialog(page), "Done").click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await tracks(page)).toEqual(["ended"]);
  await expect(button(page, "Camera")).toBeFocused();
  await expect(covers(page)).toHaveCount(2);
  for (const { type, width, height } of await storedCovers(page)) {
    expect([type, Math.max(width, height) <= 896, width > 0]).toEqual(["image/jpeg", true, true]);
  }

  await openCamera(page);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await tracks(page)).toEqual(["ended", "ended"]);
});

test("a camera answer after closing is stopped at once", async ({ page }) => {
  await watchCamera(page, true);
  await openScan(page);
  await button(page, "Camera").click();
  await expect.poll(() => page.evaluate((name) => !!(window as any)[name].answer, camera())).toBe(true);
  await expect(button(dialog(page), "Capture")).toBeDisabled();
  await button(dialog(page), "Done").click();
  await page.evaluate((name) => (window as any)[name].answer(), camera());
  await expect.poll(() => tracks(page)).toEqual(["ended"]);
});

test("the camera is off while the page is hidden and comes back", async ({ page }) => {
  await watchCamera(page);
  await openScan(page);
  await openCamera(page);
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

  await hide(true);
  await expect.poll(() => tracks(page)).toEqual(["ended"]);
  await expect(button(dialog(page), "Capture")).toBeDisabled();
  await hide(false);
  await expect.poll(() => tracks(page)).toEqual(["ended", "live"]);
  await button(dialog(page), "Capture").click();
  await expect(dialog(page).getByText("1/30")).toBeVisible();
});

test("leaving for the Catalog with the camera on stops it", async ({ page }) => {
  await watchCamera(page);
  await openScan(page);
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect(page).toHaveURL("/catalog");
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await openCamera(page);
  await page.goBack();
  await expect(page).toHaveURL("/catalog");
  await expect.poll(() => tracks(page)).toEqual(["ended"]);
});

for (const [name, words] of [
  ["NotAllowedError", "The camera is not allowed."],
  ["NotFoundError", "No camera was found."],
]) {
  test(`no camera (${name}): the message, and Upload works`, async ({ page, photo }) => {
    await page.addInitScript((name) => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", name));
    }, name);
    await openScan(page);
    await button(page, "Camera").click();
    await expect(dialog(page).getByRole("alert")).toContainText(words);
    await expect(dialog(page).getByRole("alert")).toContainText("You can upload photos instead.");
    await expect(button(dialog(page), "Capture")).toHaveCount(0);
    await expectAccessible(page);

    await button(dialog(page), "Try again").click();
    await expect(dialog(page).getByRole("alert")).toContainText(words);

    const chooser = page.waitForEvent("filechooser");
    await button(dialog(page), "Upload").click();
    await (await chooser).setFiles([await photo(), await photo({ text: "Two" })]);
    await expect(dialog(page).getByText("2/30")).toBeVisible();
    await button(dialog(page), "Done").click();
    await expect(covers(page)).toHaveCount(2);
  });
}

testBoth("remove and retake", async ({ page, photo }) => {
  await openScan(page);
  const of = (width: number) => photo({ width, height: 400, text: `W${width}` });
  await upload(page, [await of(300), await of(310), await of(320)]);
  await expect(covers(page)).toHaveCount(3);
  const before = await storedCovers(page);
  const shown = () => covers(page).evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth));

  await button(page, "Retake cover 2").click();
  await expect(dialog(page).getByRole("heading", { name: "Retake cover 2" })).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await button(dialog(page), "Upload").click();
  expect((await chooser).isMultiple()).toBe(false);
  await (await chooser).setFiles(await of(330));
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(shown).toEqual([300, 330, 320]);
  await expect(button(page, "Retake cover 2")).toBeFocused();
  const after = await storedCovers(page);
  expect(after.map(({ id, receipt }) => [id, receipt])).toEqual(before.map(({ id, receipt }) => [id, receipt]));
  await expect.poll(() => photoCount(page)).toBe(3);

  // With the camera, and then given up.
  await button(page, "Retake cover 1").click();
  await button(dialog(page), "Capture").click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(shown).not.toContain(300);
  await expect(covers(page)).toHaveCount(3);
  await page.waitForTimeout(550); // sooner, a tap where **Capture** was counts as its second half
  await button(page, "Retake cover 3").click();
  await button(dialog(page), "Cancel").click();
  await expect.poll(async () => (await widths(page))[2]).toBe(320);

  await button(page, "Remove cover 2").click();
  await expect.poll(async () => (await widths(page)).slice(1)).toEqual([320]);
  await expect(covers(page)).toHaveCount(2);
  await expect.poll(() => photoCount(page)).toBe(2);
  await page.reload();
  await expect.poll(async () => (await shown())[1]).toBe(320);
});

// ---- Beside the checklist ----

for (const phase of ["scanning", "review", "saving"] as const) {
  test(`in phase ${phase}, new covers go to the next batch`, async ({ page, photo }) => {
    await signIn(page);
    const current = { ...newBatch(), phase, rows: [newRow({ title: "First" }), newRow({ title: "Second" })] };
    await seedBatch(page, current);
    await page.goto("/scan");
    await expect(page.getByRole("heading", { name: "Next batch" })).toBeVisible();
    await expect(page.getByText("New covers go to the next batch.")).toBeVisible();
    await expect(page.getByText("0/30")).toBeVisible();

    await upload(page, [await photo({ width: 300, height: 400 }), await photo({ width: 310, height: 400 })]);
    await expect(page.getByText("2/30")).toBeVisible();
    await page.getByText("2 covers for the next batch").click();
    await expect(covers(page)).toHaveCount(2);
    await button(page, "Camera").click();
    await expect(dialog(page).getByRole("heading", { name: "Camera: next batch" })).toBeVisible();
    await button(dialog(page), "Capture").click();
    await expect(dialog(page).getByText("3/30")).toBeVisible();
    await button(dialog(page), "Done").click();

    await page.reload();
    await expect(page.getByText("3/30")).toBeVisible();
    expect((await storedCovers(page, "next")).slice(0, 2).map((cover) => cover.width)).toEqual([300, 310]);
    expect((await storedCovers(page)).map((cover) => cover.id)).toEqual(current.rows.map((row) => row.id));
    expect(await photoCount(page)).toBe(5);
  });
}

test("a full next batch says so, and a photo without a row is deleted", async ({ page, photo }) => {
  await startDemo(page);
  const rows = (count: number) => Array.from({ length: count }, (_, n) => newRow({ title: `Book ${n + 1}` }));
  await seedBatch(page, { ...newBatch(), phase: "review", rows: rows(2) });
  await seedBatch(page, { ...newBatch(), rows: rows(5) }, [], "next");
  await page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction("covers", "readwrite");
      tx.objectStore("covers").put(new Blob(["x"]), ["demo", "loose"]);
      tx.oncomplete = () => resolve();
    });
    db.close();
  }, DB_NAME);

  await page.goto("/scan");
  await expect(page.getByText("5/5 covers. The next batch is full.")).toBeVisible();
  await expect.poll(() => photoCount(page)).toBe(7);
  await upload(page, [await photo()]);
  await expect(page.getByText("A batch holds 5. 1 cover was not added.")).toBeVisible();
});

test("a batch that cannot be read: a message, nothing written, and Try again", async ({ page }) => {
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    (window as any).__broken = location.pathname === "/scan";
    IDBObjectStore.prototype.get = function (key) {
      if ((window as any).__broken && this.name === "batches") throw new DOMException("damaged", "UnknownError");
      return get.call(this, key);
    };
  });
  await signIn(page);
  const batch = { ...newBatch(), rows: [newRow({ title: "Kept" })] };
  await seedBatch(page, batch);
  await page.goto("/scan");
  await expect(page.getByRole("alert").filter({ hasText: "could not be read" })).toContainText(
    "Nothing was changed or deleted.",
  );
  await expect(button(page, "Camera")).toHaveCount(0);
  await expect(button(page, "Upload")).toHaveCount(0);

  await page.evaluate(() => ((window as any).__broken = false));
  await button(page, "Try again").click();
  await expect(covers(page)).toHaveCount(1);
  expect((await storedCovers(page)).map((cover) => cover.id)).toEqual([batch.rows[0].id]);
});

test("dropped files are added", async ({ page, photo }) => {
  await openScan(page);
  const files = [await photo({ text: "A" }), await photo({ text: "B" })].map(({ name, mimeType, buffer }) => ({
    name,
    mimeType,
    data: buffer.toString("base64"),
  }));
  const transfer = await page.evaluateHandle(async (files) => {
    const transfer = new DataTransfer();
    for (const { name, mimeType, data } of files) {
      const blob = await (await fetch(`data:${mimeType};base64,${data}`)).blob();
      transfer.items.add(new File([blob], name, { type: mimeType }));
    }
    return transfer;
  }, files);
  const section = page.getByRole("region", { name: "Covers" });
  await section.dispatchEvent("dragenter", { dataTransfer: transfer });
  await expect(section).toHaveClass(/border-dashed/);
  await section.dispatchEvent("dragover", { dataTransfer: transfer });
  await section.dispatchEvent("drop", { dataTransfer: transfer });
  await expect(covers(page)).toHaveCount(2);
  await expect(section).not.toHaveClass(/border-dashed/);
});

/** Presses Tab until the button has the focus. */
async function tabTo(page: Page, name: string) {
  const wanted = button(page, name);
  for (let presses = 0; presses < 30; presses++) {
    if (await wanted.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(wanted).toBeFocused();
  await expect(wanted).not.toHaveCSS("outline-style", "none");
}

testBoth("capture works with the keyboard only and has no axe errors", async ({ page, photo }) => {
  await openScan(page);
  await expectAccessible(page);

  const chooser = page.waitForEvent("filechooser");
  await tabTo(page, "Upload");
  await page.keyboard.press("Enter");
  await (await chooser).setFiles([await photo({ text: "A" }), file("notes.pdf", "application/pdf")]);
  await expect(covers(page)).toHaveCount(1);
  await expectAccessible(page);

  await button(page, "Camera").focus();
  await page.keyboard.press("Enter");
  await expect(button(dialog(page), "Capture")).toBeEnabled();
  await tabTo(page, "Capture");
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByText("2/30")).toBeVisible();
  await expect(button(dialog(page), "Capture")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "Camera")).toBeFocused();

  await tabTo(page, "Retake cover 1");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press("Escape");
  await expect(button(page, "Retake cover 1")).toBeFocused();

  await tabTo(page, "Remove cover 1");
  await page.keyboard.press("Enter");
  await expect(covers(page)).toHaveCount(1);
  await expect(button(page, "Remove cover 1")).toBeFocused();
  await page.waitForTimeout(600); // a second removal within half a second counts as a double tap
  await page.keyboard.press("Enter");
  await expect(covers(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Covers" })).toBeFocused();
});

test("no sideways scrolling at 360 px, and targets of 44 px", async ({ page, photo }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openScan(page);
  await upload(page, [await photo(), file(`${"x".repeat(300)}.pdf`, "application/pdf")]);
  await expect(covers(page)).toHaveCount(1);
  await expectNoSidewaysScroll(page);
  for (const name of ["Camera", "Upload", "Retake cover 1", "Remove cover 1", "Close message"]) {
    const box = (await button(page, name).boundingBox())!;
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44);
  }
  await button(page, "Close message").click();
  await openCamera(page);
  await expectNoSidewaysScroll(page);
  await expect(button(dialog(page), "Done")).toBeInViewport({ ratio: 1 });
});

// ---- Double taps, Cancel, drops and messages ----

/** While `__hold` is set, decoding a photo waits for `release`. Rows are only added after it. */
function holdPhotos(page: Page) {
  return page.addInitScript(() => {
    const real = window.createImageBitmap;
    const waiting: (() => void)[] = [];
    (window as any).__release = () => {
      (window as any).__hold = false;
      waiting.splice(0).forEach((go) => go());
    };
    window.createImageBitmap = (async (...args: Parameters<typeof real>) => {
      if ((window as any).__hold) await new Promise<void>((resolve) => waiting.push(resolve));
      return real(...args);
    }) as typeof real;
  });
}
const hold = (page: Page) => page.evaluate(() => void ((window as any).__hold = true));
const release = (page: Page) => page.evaluate(() => (window as any).__release());

const several = (one: Photo, count: number) =>
  Array.from({ length: count }, (_, n) => ({ ...one, name: `${n}.jpg` }));

type Point = { x: number; y: number };

/**
 * Scrolls so that a button of the page behind the dialog lies under a point of `target`. Returns that point
 * and the name of the button.
 */
async function overPageButton(page: Page, target: Locator) {
  const area = (await target.boundingBox())!;
  const found = await page.evaluate((area) => {
    const y = area.y + area.height / 2;
    for (let x = area.x + 6; x < area.x + area.width - 6; x += 8) {
      for (const button of document.querySelectorAll<HTMLElement>("main button")) {
        const name = button.getAttribute("aria-label") ?? button.textContent!;
        if (button.closest("dialog") || !/^(Retake|Remove|Upload|Camera)/.test(name)) continue;
        const box = button.getBoundingClientRect();
        const top = box.top + box.height / 2 - y + scrollY;
        const reachable = top >= 0 && top <= document.documentElement.scrollHeight - innerHeight;
        if (x <= box.left + 2 || x >= box.right - 2 || !reachable) continue;
        scrollTo(0, top);
        return { x, y, name };
      }
    }
    return null;
  }, area);
  expect(found, "a button of the page under the dialog's button").not.toBeNull();
  return found!;
}

/** Two quick taps with a finger, or clicks with the mouse. `between` runs after the first one. */
async function doubleTap(page: Page, { x, y }: Point, touch: boolean, between: () => Promise<unknown>) {
  const tap = (clickCount: number) =>
    touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y, { delay: 10 * clickCount });
  await tap(1);
  const first = Date.now();
  await between();
  expect(Date.now() - first, "too slow to count as a double tap").toBeLessThan(450);
  await tap(2);
}

testBoth("a double tap that closes the camera presses nothing under it", async ({ page, photo }) => {
  const touch = page.viewportSize()!.width < 500;
  await openScan(page);
  await upload(page, several(await photo({ width: 60, height: 80 }), 12));
  await expect(covers(page)).toHaveCount(12);
  let choosers = 0;
  page.on("filechooser", () => choosers++);
  const ids = () => storedCovers(page).then((rows) => rows.map((row) => row.id));
  const before = await ids();

  for (const [opener, closer] of [
    ["Camera", "Done"],
    ["Camera", "Close"],
    ["Retake cover 5", "Cancel"],
    ["Retake cover 5", "Close"],
    ["Retake cover 5", "Capture"],
  ]) {
    // On a wide screen no button of the page can be scrolled under the dialog's X.
    if (closer === "Close" && !touch) continue;
    await test.step(`${opener}, ${closer}`, async () => {
      await page.waitForTimeout(550); // the guard of the step before is gone
      await button(page, opener).evaluate((element: HTMLElement) => element.click());
      if (closer !== "Close") await expect(button(dialog(page), "Capture")).toBeEnabled();
      const point = await overPageButton(page, button(dialog(page), closer));
      await doubleTap(page, point, touch, () => expect(dialog(page)).toHaveCount(0));
      await page.waitForTimeout(300); // time for what the second tap must not do
      await expect(dialog(page)).toHaveCount(0);
      expect(choosers).toBe(0);
    });
  }
  expect(await ids()).toEqual(before);
});

test("a tap elsewhere right after the camera closes still works", async ({ page }) => {
  await openScan(page);
  await openCamera(page);
  await button(dialog(page), "Done").click();
  await button(page, "Camera").click(); // far from **Done**, and at once
  await expect(dialog(page)).toBeVisible();
});

for (const how of ["Cancel", "Close", "Escape"]) {
  for (const kind of ["a photo", "a broken file"]) {
    test(`${how} during a retake with ${kind} keeps the old photo`, async ({ page, photo }) => {
      await holdPhotos(page);
      await openScan(page);
      await upload(page, [await photo({ width: 300, height: 400 })]);
      await expect(covers(page)).toHaveCount(1);
      await button(page, "Retake cover 1").click();
      await hold(page);
      await dialog(page)
        .locator("input[type=file]")
        .setInputFiles(kind === "a photo" ? await photo({ width: 333, height: 400 }) : file("bad.jpg", "image/jpeg"));
      if (how === "Escape") await page.keyboard.press("Escape");
      else await button(dialog(page), how).click();
      await expect(dialog(page)).toHaveCount(0);

      await page.waitForTimeout(550);
      await openCamera(page);
      // Every message that shows from now on, also one that is gone again a moment later.
      await page.evaluate(() => {
        const seen: string[] = ((window as any).__messages = []);
        new MutationObserver(() => {
          document.querySelectorAll('dialog [role="alert"]').forEach((alert) => seen.push(alert.textContent!));
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
      });
      await release(page);
      // A new cover is prepared after the retake, so the retake has ended when it is there.
      await button(dialog(page), "Capture").click();
      await expect(dialog(page).getByText("2/30")).toBeVisible();
      await expect(dialog(page)).toBeVisible();
      expect(await page.evaluate(() => (window as any).__messages)).toEqual([]);
      expect((await widths(page))[0]).toBe(300);
      await expect.poll(() => photoCount(page)).toBe(2);
    });
  }
}

/** Whether the page keeps the browser from opening a file dropped on it. */
const dropIsCaught = (page: Page) =>
  page.evaluate(() =>
    ["dragover", "drop"].map((type) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["x"], "a.jpg", { type: "image/jpeg" }));
      const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
      document.querySelector("h1")!.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );

test("a file dropped on a locked batch is swallowed", async ({ page }) => {
  await openScan(page);
  const second = await page.context().newPage();
  await second.goto("/scan");
  await expect(second.getByText("open in another tab")).toBeVisible();
  expect(await dropIsCaught(second)).toEqual([true, true]);
  expect(await photoCount(page)).toBe(0);
});

test("a file dropped on a batch that cannot be read is swallowed", async ({ page }) => {
  await page.addInitScript(() => {
    IDBObjectStore.prototype.get = () => {
      throw new DOMException("damaged", "UnknownError");
    };
  });
  await signIn(page);
  await page.goto("/scan");
  await expect(page.getByText("could not be read")).toBeVisible();
  expect(await dropIsCaught(page)).toEqual([true, true]);
  expect(await photoCount(page)).toBe(0);
});

test("a second upload keeps what the first refused", async ({ page, photo }) => {
  await holdPhotos(page);
  await openScan(page);
  const one = await photo();
  await hold(page);
  await upload(page, [one, file("first.pdf", "application/pdf")]);
  await upload(page, [one, file("second.pdf", "application/pdf")]);
  await release(page);
  await expect(covers(page)).toHaveCount(2);
  const message = page.getByRole("alert").filter({ hasText: ".pdf" });
  await expect(message).toContainText("first.pdf");
  await expect(message).toContainText("second.pdf");

  // A later upload starts afresh.
  await upload(page, [one]);
  await expect(covers(page)).toHaveCount(3);
  await expect(message).toHaveCount(0);
});

test("Capture waits for the picture, also after the camera was turned off", async ({ page }) => {
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if ((window as any).__slow) await new Promise<void>((resolve) => ((window as any).__answer = resolve));
      const stream = await real(constraints);
      (window as any).__track = stream.getTracks()[0];
      return stream;
    };
  });
  await openScan(page);
  await openCamera(page);
  await page.evaluate(() => {
    (window as any).__slow = true;
    (window as any).__track.dispatchEvent(new Event("ended"));
  });
  await expect(dialog(page).getByRole("alert")).toContainText("The camera was turned off.");
  await button(dialog(page), "Try again").click();
  await expect(page.getByLabel("Camera picture")).toBeVisible();
  await expect(button(dialog(page), "Capture")).toBeDisabled();
  await page.evaluate(() => (window as any).__answer());
  await expect(button(dialog(page), "Capture")).toBeEnabled();
});

test("opening a camera clears older messages, and so does leaving a retake", async ({ page, photo }) => {
  await openScan(page);
  const refused = file("notes.pdf", "application/pdf");
  const message = page.getByRole("alert").filter({ hasText: "Use a JPG" });
  await upload(page, [await photo(), refused]);
  await expect(message).toBeVisible();
  await button(page, "Camera").click();
  await expect(button(dialog(page), "Capture")).toBeEnabled();
  await expect(message).toHaveCount(0);
  await button(dialog(page), "Done").click();

  await page.waitForTimeout(550);
  await upload(page, [refused]);
  await expect(message).toBeVisible();
  await button(page, "Retake cover 1").click();
  await expect(message).toHaveCount(0);
  await dialog(page).locator("input[type=file]").setInputFiles(refused);
  await expect(message).toBeVisible();
  await button(dialog(page), "Cancel").click();
  await expect(message).toHaveCount(0);
});

test("after Close message the focus stays near", async ({ page, photo }) => {
  await openScan(page);
  await upload(page, [await photo(), file("notes.pdf", "application/pdf")]);
  await button(page, "Close message").click();
  await expect(page.getByRole("heading", { name: "Covers" })).toBeFocused();

  await button(page, "Retake cover 1").click();
  await dialog(page).locator("input[type=file]").setInputFiles(file("notes.pdf", "application/pdf"));
  await button(dialog(page), "Close message").click();
  await expect(button(dialog(page), "Close")).toBeFocused();
});

test("the browser asks before closing only while photos are being added", async ({ page, photo }) => {
  await holdPhotos(page);
  await openScan(page);
  const asked: string[] = [];
  page.on("dialog", async (question) => {
    asked.push(question.type());
    await question.dismiss(); // stay
  });
  const reload = async () => {
    await page.reload();
    await expect(button(page, "Camera")).toBeVisible();
  };
  // Browsers ask only after the user did something on the page.
  const use = () => page.getByRole("heading", { name: "Scan" }).click();

  await use();
  await reload();
  await upload(page, [await photo()]);
  await expect(covers(page)).toHaveCount(1);
  await use();
  await reload();
  expect(asked).toEqual([]);

  await hold(page);
  await upload(page, [await photo()]);
  await expect(page.getByText("Adding 1 of 1")).toBeVisible();
  await use();
  await page.evaluate(() => location.reload());
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  // Inside the app nothing is lost, so nothing is asked.
  await page.getByRole("navigation").getByRole("link", { name: "Catalog" }).click();
  await expect(page).toHaveURL("/catalog");
  await release(page);
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await expect(covers(page)).toHaveCount(2);
  await use();
  await reload();
  expect(asked).toEqual(["beforeunload"]);
});

test("Back during a retake closes the camera", async ({ page, photo }) => {
  await watchCamera(page);
  await signIn(page);
  await page.goto("/catalog");
  await page.getByRole("navigation").getByRole("link", { name: "Scan" }).click();
  await upload(page, [await photo({ width: 300, height: 400 })]);
  await button(page, "Retake cover 1").click();
  await expect(button(dialog(page), "Capture")).toBeEnabled();
  await page.goBack();
  await expect(page).toHaveURL("/catalog");
  await expect.poll(() => tracks(page)).toEqual(["ended"]);
  await page.goForward();
  await expect(covers(page)).toHaveCount(1);
  await expect(dialog(page)).toHaveCount(0);
  expect(await widths(page)).toEqual([300]);
});

test("a key press right after the camera closes works", async ({ page }) => {
  page.on("filechooser", () => {}); // from the start: otherwise the key can be faster than the listening
  await openScan(page);
  await openCamera(page);
  await button(dialog(page), "Done").press("Enter");
  await expect(button(page, "Camera")).toBeFocused();
  await page.getByRole("button", { name: "Upload" }).focus();
  const chooser = page.waitForEvent("filechooser", { timeout: 2000 });
  await page.keyboard.press("Enter");
  await chooser;
});

test("two uploads over the limit count every cover that was not added", async ({ page, photo }) => {
  await holdPhotos(page);
  await openScan(page);
  const one = await photo({ width: 60, height: 80 });
  await upload(page, several(one, 29));
  await expect(covers(page)).toHaveCount(29);
  await hold(page);
  await upload(page, several(one, 2)); // one fits, one does not
  await upload(page, several(one, 1)); // does not fit
  await release(page);
  await expect(page.getByText(/Adding/)).toHaveCount(0);

  await expect(page.getByRole("alert").filter({ hasText: "not added" })).toHaveText(
    "A batch holds 30. 2 covers were not added.",
  );
});
