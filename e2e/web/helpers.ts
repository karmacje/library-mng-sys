import { AxeBuilder } from "@axe-core/playwright";
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Page,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
  test as base,
  type TestInfo,
} from "@playwright/test";

import type { Batch } from "../../lib/batch";
import { DB_NAME, DB_VERSION, STORES } from "../../lib/drafts";
import { DEMO_KEY, SESSION_KEY } from "../../lib/session";

export { expect };

/** The backend itself. The site passes on `/api/` only. */
export const BACKEND = `http://127.0.0.1:${process.env.E2E_PORT || "8123"}`;
/** The one owner in the test database, and the headers for asking the API directly. */
export const OWNER_ID = "00000000-0000-4000-8000-0000000000a1";
export const OWNER = { Authorization: "Bearer owner-token" };

export type Photo = { name: string; mimeType: string; buffer: Buffer };
type PhotoOptions = {
  width?: number;
  height?: number;
  type?: "image/jpeg" | "image/png" | "image/webp";
  /** Printed on the cover. Another text makes another file. */
  text?: string;
  /** Random pixels, for a very large file. */
  noise?: boolean;
  /** No background. Not for JPEG. */
  transparent?: boolean;
  /** EXIF orientation, 1 to 8, as a turned phone writes it. JPEG only. */
  orientation?: number;
};

type PhotoFixture = {
  /** `await photo({ width, height, type, text })`: a file for `setInputFiles`, with a red top left corner. */
  photo: (options?: PhotoOptions) => Promise<Photo>;
};

/**
 * Use this `test` for every browser test. Before each one it resets the backend. Afterwards it fails
 * the test if the page asked any host but 127.0.0.1, or wrote an error to the console that the test did
 * not expect: see `allowConsole`.
 */
export const test = base.extend<{ guard: void }, PhotoFixture>({
  guard: [
    async ({ context, request }, use) => {
      expect((await request.post(`${BACKEND}/__test/reset`)).ok()).toBe(true);
      const problems: string[] = [];
      const allowed: RegExp[] = [];
      allowedIn.set(context, allowed);
      context.on("request", (sent) => {
        const { protocol, hostname, href } = new URL(sent.url());
        if (/^(https?|wss?):$/.test(protocol) && hostname !== "127.0.0.1") problems.push(`Request to ${href}`);
      });
      context.on("console", (message) => {
        if (message.type() === "error") problems.push(`${message.text()} (${message.location().url})`);
      });
      context.on("weberror", (error) => problems.push(`Uncaught: ${error.error().message}`));
      await use();
      const unexpected = problems.filter((problem) => !allowed.some((pattern) => pattern.test(problem)));
      expect(unexpected, "requests to other hosts, and console errors").toEqual([]);
    },
    { auto: true },
  ],
  photo: [
    async ({ browser }, use) => {
      const page = await browser.newPage();
      await use((options) => takePhoto(page, options));
      await page.close();
    },
    { scope: "worker" },
  ],
});

const allowedIn = new WeakMap<BrowserContext, RegExp[]>();

/** Expects console errors like this one. A failed request writes "… status of 503 … (<its URL>)". */
export function allowConsole(page: Page, pattern: RegExp) {
  allowedIn.get(page.context())!.push(pattern);
}

type Fixtures = PlaywrightTestArgs &
  PlaywrightTestOptions &
  PlaywrightWorkerArgs &
  PlaywrightWorkerOptions &
  PhotoFixture;

/** For the items marked **(phone)**: runs the test at 1280 px and again on a phone screen of 390 px. */
export function testBoth(title: string, body: (fixtures: Fixtures, info: TestInfo) => Promise<void>) {
  test(title, body);
  test.describe("phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    test(title, body);
  });
}

// ---- Modes ----

const session = () => ({
  access_token: "owner-token",
  refresh_token: "owner-refresh-token",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {
    id: OWNER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "owner@example.test",
    app_metadata: {},
    user_metadata: {},
    created_at: "2027-01-01T00:00:00Z",
  },
});

/** Supabase, as far as the site needs it: any sign-in or renewal works and gives the owner's token. */
export async function mockAuth(page: Page) {
  await mockStorage(page);
  await page.route("**/auth/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/token")) return route.fulfill({ json: session() });
    if (path.endsWith("/user")) return route.fulfill({ json: session().user });
    if (path.endsWith("/logout")) return route.fulfill({ status: 204 });
    return route.fulfill({ status: 404, json: { code: 404, msg: "not part of the test" } });
  });
}

type StorageCall = {
  /** `sign`: links for paths. `read`: an image is loaded from its link. */
  kind: "upload" | "sign" | "read" | "delete";
  paths: string[];
};
type StorageMock = {
  /** The paths of the photos that are there. Change it to add or lose one. */
  files: Set<string>;
  /** Every request so far. */
  calls: StorageCall[];
  /**
   * What goes wrong: a status such as 500, no connection, or no answer at all. Undefined: nothing.
   * For a status or `abort` the browser writes an error to the console: see `allowConsole`.
   */
  fail: (call: StorageCall) => number | "abort" | "hang" | undefined;
};

const storages = new WeakMap<BrowserContext, StorageMock>();

/**
 * Supabase Storage for every tab of this browser. `signIn` and `mockAuth` install it, and calling it again gives
 * the same one: `const storage = await mockStorage(page); storage.fail = ({ kind }) => kind === "upload" ? 500 : undefined`.
 * Every photo is a picture with the first letters of its receipt.
 */
export async function mockStorage(page: Page): Promise<StorageMock> {
  const context = page.context();
  const known = storages.get(context);
  if (known) return known;
  const mock: StorageMock = { files: new Set(), calls: [], fail: () => undefined };
  storages.set(context, mock);
  await context.route("**/storage/v1/**", async (route) => {
    const request = route.request();
    const path = decodeURIComponent(new URL(request.url()).pathname.split("/storage/v1/object/")[1] ?? "");
    const call = ((): StorageCall | null => {
      if (path === "sign/covers") return { kind: "sign", paths: request.postDataJSON().paths };
      if (path.startsWith("sign/covers/")) return { kind: "read", paths: [path.slice("sign/covers/".length)] };
      if (path === "covers" && request.method() === "DELETE") {
        return { kind: "delete", paths: request.postDataJSON().prefixes };
      }
      const upload = path.startsWith("covers/") && request.method() === "POST";
      return upload ? { kind: "upload", paths: [path.slice("covers/".length)] } : null;
    })();
    if (!call) return route.fulfill({ status: 400, json: { message: "not part of the test" } });
    mock.calls.push(call);
    const problem = mock.fail(call);
    if (problem === "hang") return;
    if (problem === "abort") return route.abort("internetdisconnected");
    if (problem) return route.fulfill({ status: problem, json: { message: "A message from Storage." } });
    const [first] = call.paths;
    switch (call.kind) {
      case "upload": {
        // As Storage does it: a second one at the same path needs this header.
        if (mock.files.has(first) && request.headers()["x-upsert"] !== "true") {
          return route.fulfill({ status: 409, json: { message: "The resource already exists" } });
        }
        mock.files.add(first);
        return route.fulfill({ json: { Id: crypto.randomUUID(), Key: `covers/${first}` } });
      }
      case "sign": {
        // Another link each time.
        const sign = (one: string) => `/object/sign/covers/${one}?token=${mock.calls.length}`;
        const answer = (one: string) =>
          mock.files.has(one)
            ? { path: one, signedURL: sign(one), error: null }
            : { path: one, signedURL: null, error: "Either the object does not exist or you do not have access to it" };
        return route.fulfill({ json: call.paths.map(answer) });
      }
      case "read": {
        if (!mock.files.has(first)) return route.fulfill({ status: 400, json: { message: "Object not found" } });
        const body =
          '<svg xmlns="http://www.w3.org/2000/svg" width="672" height="896"><rect width="672" height="896" fill="#3b6ea5"/>' +
          `<text x="40" y="450" font-size="120" fill="white">${first.split("/")[1].slice(0, 8)}</text></svg>`;
        return route.fulfill({ contentType: "image/svg+xml", body });
      }
      case "delete":
        for (const one of call.paths) mock.files.delete(one);
        return route.fulfill({ json: call.paths.map((name) => ({ name })) });
    }
  });
  return mock;
}

/** An empty page of the site, to reach its storage while none of its code runs. */
async function openBlank(page: Page) {
  const url = "/__blank";
  const body = '<!doctype html><title>Blank</title><link rel="icon" href="data:,">';
  await page.route(`**${url}`, (route) => route.fulfill({ contentType: "text/html", body }));
  await page.goto(url);
}

/** The owner's session is stored in the browser. Then open a page: `await page.goto("/scan")`. */
export async function signIn(page: Page) {
  await mockAuth(page);
  await openBlank(page);
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [SESSION_KEY, JSON.stringify(session())]);
}

/** Demo is chosen in the browser. Then open a page: `await page.goto("/scan")`. */
export async function startDemo(page: Page) {
  await openBlank(page);
  await page.evaluate(([key]) => localStorage.setItem(key, "demo"), [DEMO_KEY]);
}

/**
 * Stores a batch for the mode chosen with `signIn` or `startDemo`. Then open `/scan`.
 * Make it with `newBatch()` and `newRow()` of `lib/batch.ts`. Photos go to the rows in order; a row without
 * one gets a small photo with its title. A `next` batch is only read beside a `current` one: store both.
 */
export async function seedBatch(page: Page, batch: Batch, photos: Photo[] = [], slot: "current" | "next" = "current") {
  await openBlank(page);
  await page.evaluate(
    async ({ batch, photos, slot, sessionKey, name, version, stores }) => {
      const session = localStorage.getItem(sessionKey);
      const ownerKey = session ? `owner:${JSON.parse(session).user.id}` : "demo";

      const covers = await Promise.all(
        batch.rows.map(async (row, n): Promise<Blob> => {
          const photo = photos[n];
          if (photo) return (await fetch(`data:${photo.mimeType};base64,${photo.data}`)).blob();
          const canvas = new OffscreenCanvas(120, 160);
          const draw = canvas.getContext("2d")!;
          draw.fillStyle = `hsl(${(n * 47) % 360} 50% 35%)`;
          draw.fillRect(0, 0, 120, 160);
          draw.fillStyle = "white";
          draw.font = "14px sans-serif";
          draw.fillText(row.title || `Cover ${n + 1}`, 8, 80, 104);
          return canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
        }),
      );

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, version);
        request.onupgradeneeded = () => {
          for (const [store, options] of Object.entries(stores)) request.result.createObjectStore(store, options);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["batches", "covers"], "readwrite");
        tx.objectStore("batches").put(batch, [ownerKey, slot]);
        batch.rows.forEach((row, n) => tx.objectStore("covers").put(covers[n], [ownerKey, row.coverId]));
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    },
    {
      batch,
      photos: photos.map(({ mimeType, buffer }) => ({ mimeType, data: buffer.toString("base64") })),
      slot,
      sessionKey: SESSION_KEY,
      name: DB_NAME,
      version: DB_VERSION,
      stores: STORES,
    },
  );
}

// ---- The fake Gemini ----

type AiEntry = {
  /**
   * Changes the automatic answer by position. Covers: `status`, `title`, `author`, `publisher`, `confidence`,
   * `field_confidence`. Genres: `subgenre_id`, `confidence`. A value that is not allowed, such as
   * `{ status: "broken" }`, makes that one item fail with `invalid_model_reply`.
   */
  rows?: object[];
  /** A code of section 5 of the parent spec. */
  error?: string;
  retry_after_seconds?: number;
  delay_ms?: number;
};

/** What the fake Gemini does next: one entry for each call. */
export async function queueAi(request: APIRequestContext, ...entries: AiEntry[]) {
  for (const data of entries) {
    const reply = await request.post(`${BACKEND}/__test/ai`, { data });
    expect(reply.ok(), await reply.text()).toBe(true);
  }
}

/** How many times the fake Gemini was called since the test began. */
export async function aiCalls(request: APIRequestContext): Promise<number> {
  return (await (await request.get(`${BACKEND}/__test/ai`)).json()).calls;
}

// ---- Errors and looks ----

const STATUS: Record<string, number> = {
  invalid_input: 422,
  too_large: 413,
  batch_full: 422,
  unauthenticated: 401,
  not_found: 404,
  duplicate: 409,
  genre_in_use: 409,
  demo_limit_reached: 429,
  rate_limited: 429,
  quota_exhausted: 429,
  timeout: 504,
  internal_error: 500,
};
const ACTION: Record<string, string> = {
  invalid_input: "fix_input",
  too_large: "fix_input",
  batch_full: "scan_this_batch",
  unauthenticated: "sign_in",
  not_found: "reload",
  duplicate: "choose_duplicate_action",
  genre_in_use: "choose_replacement",
  demo_limit_reached: "come_back_tomorrow",
  rate_limited: "wait",
  quota_exhausted: "try_later",
  not_configured: "check_setup",
  auth_rejected: "check_setup",
};

type Failure = { status?: number; message?: string; retry_after_seconds?: number; items?: unknown[]; times?: number };

/**
 * Answers `url`, such as `**\/api/taxonomy`, with the error envelope of the backend, and expects the line that
 * the browser then writes to the console. `times`: how often, before the real backend answers again.
 * The owner's `unauthenticated` is asked for a second time with a new token, so it needs `times: 2` to be seen.
 */
export async function failApi(page: Page, url: string, code: string, { status, times, ...more }: Failure = {}) {
  const wait = [429].includes(STATUS[code]) ? { retry_after_seconds: 60 } : {};
  const error = { code, message: "A message from the server.", action: ACTION[code] ?? "retry", ...wait, ...more };
  const answer = status ?? STATUS[code] ?? 503;
  allowConsole(page, new RegExp(`status of ${answer}`));
  await page.route(url, (route) => route.fulfill({ status: answer, json: { request_id: OWNER_ID, error } }), { times });
}

/** Error messages on the page, without the invisible one that Next adds for page changes. */
export const alerts = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

/** Nothing is wider than the screen. */
export async function expectNoSidewaysScroll(page: Page) {
  // Not `innerWidth`: on a phone it grows with a page that is too wide.
  const content = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(content, "the page is wider than the screen").toBeLessThanOrEqual(page.viewportSize()!.width);
}

/** No axe errors on the page as it is now. */
export async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => [id, ...nodes.map((node) => node.html)])).toEqual([]);
}

// ---- Photos ----

async function takePhoto(page: Page, options: PhotoOptions = {}): Promise<Photo> {
  const { width = 600, height = 800, type = "image/jpeg", text = "Cover", noise, transparent, orientation } = options;
  const data = await page.evaluate(
    async ({ width, height, type, text, noise, transparent }) => {
      const canvas = new OffscreenCanvas(width, height);
      const draw = canvas.getContext("2d")!;
      if (noise) {
        const pixels = draw.createImageData(width, height);
        for (let at = 0; at < pixels.data.length; at += 65_536) {
          crypto.getRandomValues(pixels.data.subarray(at, at + 65_536));
        }
        for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = 255;
        draw.putImageData(pixels, 0, 0);
      } else if (!transparent) {
        draw.fillStyle = "#3b6ea5";
        draw.fillRect(0, 0, width, height);
      }
      const unit = Math.min(width, height) / 10;
      draw.fillStyle = "#ff0000";
      draw.fillRect(0, 0, unit, unit);
      draw.fillStyle = "#101010";
      draw.font = `${unit}px sans-serif`;
      draw.fillText(text, unit, height / 2, width - 2 * unit);
      const blob = await canvas.convertToBlob({ type, quality: 0.9 });
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.readAsDataURL(blob);
      });
      return url.slice(url.indexOf(",") + 1);
    },
    { width, height, type, text, noise, transparent },
  );
  let buffer = Buffer.from(data, "base64");
  if (orientation) buffer = Buffer.concat([buffer.subarray(0, 2), exif(orientation), buffer.subarray(2)]);
  return { name: `${text}.${type.slice("image/".length).replace("jpeg", "jpg")}`, mimeType: type, buffer };
}

/** An EXIF part that holds the orientation and nothing else. */
function exif(orientation: number): Buffer {
  const tag = [0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0];
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, ...tag, 0, 0, 0, 0];
  const body = [...Buffer.from("Exif\0\0"), ...tiff];
  return Buffer.from([0xff, 0xe1, 0, body.length + 2, ...body]);
}
