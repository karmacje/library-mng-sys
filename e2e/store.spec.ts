// Repeated request_id and the AI result cache, against the real server (fake AI).
// The fake AI reports 100 input and 10 output tokens per call, so zero usage means no call.
import { randomUUID } from "node:crypto";
import { type APIRequestContext, type APIResponse, expect, test } from "@playwright/test";

const OWNER = { Authorization: "Bearer owner-token" };
const USED = { input_tokens: 100, output_tokens: 10 };
const ZERO = { input_tokens: 0, output_tokens: 0 };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

type Headers = Record<string, string>;
// Bytes after the end of a PNG are ignored by the reader but give another content hash.
const cover = (id: string, tag = "one") => ({
  id,
  mime_type: "image/png",
  data: Buffer.concat([PNG, Buffer.from(tag)]).toString("base64"),
});
const book = (id: string, title: string, author = "", publisher = "") => ({ id, title, author, publisher });
const body = (items: object[], extra: object = {}) => ({ request_id: randomUUID(), items, ...extra });

const ENDPOINTS = [
  { name: "extract", items: [cover("a")], changed: [cover("a", "two")] },
  { name: "classify", items: [book("a", "Dune")], changed: [book("a", "Emma")] },
];

const send = (request: APIRequestContext, name: string, data: object, headers: Headers = OWNER) =>
  request.post(`/api/${name}`, { data, headers });

async function ok(reply: APIResponse) {
  expect(reply.status(), await reply.text()).toBe(200);
  return reply.json();
}

async function refused(reply: APIResponse, status: number, code: string) {
  expect(reply.status(), await reply.text()).toBe(status);
  const json = await reply.json();
  expect(json.error.code).toBe(code);
  return json;
}

for (const { name, items, changed } of ENDPOINTS) {
  test.describe(name, () => {
    test("a repeat gets the stored reply, changed data under the same ID is refused", async ({ request }) => {
      const sent = body(items);
      const first = await ok(await send(request, name, sent));
      expect(first.usage).toEqual(USED);
      // The stored reply keeps the first usage, although nothing ran again.
      expect(await ok(await send(request, name, sent))).toEqual(first);
      expect(await ok(await send(request, name, { ...sent, request_id: sent.request_id.toUpperCase() }))).toEqual(first);
      expect(await ok(await send(request, name, { ...sent, skip_cache: false }))).toEqual(first);

      for (const other of [{ ...sent, items: changed }, { ...sent, skip_cache: true }]) {
        const json = await refused(await send(request, name, other), 422, "invalid_input");
        expect(json.request_id).toBe(sent.request_id);
      }
      expect(await ok(await send(request, name, sent))).toEqual(first);
    });

    test("the same request many times at once, then a retry", async ({ request }) => {
      const sent = body(items);
      const replies = await Promise.all(Array.from({ length: 12 }, () => send(request, name, sent)));
      const done: object[] = [];
      for (const reply of replies) {
        if (reply.status() === 200) done.push(await reply.json());
        else expect((await refused(reply, 429, "rate_limited")).error.retry_after_seconds).toBe(5);
      }
      expect(done.length).toBeGreaterThan(0);
      const later = await ok(await send(request, name, sent));
      for (const reply of done) expect(reply).toEqual(later);
    });

    test("a client that gives up can retry", async ({ request }) => {
      const sent = body(items);
      await request.post(`/api/${name}`, { data: sent, headers: OWNER, timeout: 5 }).catch(() => {});
      let last!: APIResponse;
      await expect.poll(async () => (last = await send(request, name, sent)).status()).toBe(200);
      expect(await ok(await send(request, name, sent))).toEqual(await last.json());
    });

    test("same content under a new ID is a cache hit, skip_cache asks again", async ({ request }) => {
      const first = await ok(await send(request, name, body(items)));
      const hit = await ok(await send(request, name, body(items)));
      expect(hit).toMatchObject({ usage: ZERO, items: first.items });
      expect((await ok(await send(request, name, body(items, { skip_cache: true })))).usage).toEqual(USED);
      expect((await ok(await send(request, name, body(items)))).usage).toEqual(ZERO);
      expect((await ok(await send(request, name, body(changed)))).usage).toEqual(USED);
    });

    test("demo: replays are free, no owner cache, IDs are separate per caller", async ({ request }) => {
      const sent = body(items);
      await ok(await send(request, name, sent));
      // The same ID and content as the owner: demo still runs the AI itself.
      const first = await ok(await send(request, name, sent, {}));
      expect(first.usage).toEqual(USED);
      for (let i = 0; i < 4; i++) expect(await ok(await send(request, name, sent, {}))).toEqual(first);
      expect((await ok(await send(request, name, body(items), {}))).usage).toEqual(USED);

      const third = body(items);
      for (let i = 0; i < 2; i++) await refused(await send(request, name, third, {}), 429, "demo_limit_reached");
      // A refused ID was released, so other data under it is not a mismatch.
      await refused(await send(request, name, { ...third, items: changed }, {}), 429, "demo_limit_reached");
      expect(await ok(await send(request, name, sent, {}))).toEqual(first);
    });
  });
}

test("classify: mixed hits and misses in a 30-item batch with odd text", async ({ request }) => {
  const titles = ["Café", "漢字の本", "\u{1F4DA} Shelf", "O'Brien \"x\"; drop table books; --", "a".repeat(1000)];
  const items = Array.from({ length: 30 }, (_, i) => book(`i${i}`, titles[i] ?? `Book ${i}`));
  expect((await ok(await send(request, "classify", body(items.slice(0, 10))))).usage).toEqual(USED);

  const sent = body(items);
  const all = await ok(await send(request, "classify", sent));
  expect(all.usage).toEqual(USED);
  expect(all.items.map((item: { id: string }) => item.id)).toEqual(items.map((item) => item.id));
  expect(await ok(await send(request, "classify", sent))).toEqual(all);
  expect((await ok(await send(request, "classify", body([...items].reverse())))).usage).toEqual(ZERO);
  await refused(await send(request, "classify", { ...sent, items: [...items].reverse() }), 422, "invalid_input");

  // Trimmed and NFC text is the same book; decomposed and padded input hits.
  const nfd = await ok(await send(request, "classify", body([book("z", "  Cafe\u0301  ")])));
  expect(nfd.usage).toEqual(ZERO);
});

test("classify: duplicates inside a batch are kept on replay and on a cache hit", async ({ request }) => {
  const items = [book("a", "Dune", "Frank"), book("b", " dune ", "FRANK"), book("c", "Emma")];
  const sent = body(items);
  const first = await ok(await send(request, "classify", sent));
  expect(first.items[1].duplicate).toEqual({ type: "batch", of: "a" });
  expect(await ok(await send(request, "classify", sent))).toEqual(first);
  expect(await ok(await send(request, "classify", body(items)))).toMatchObject({ items: first.items, usage: ZERO });
});

test("extract: invalid covers mixed with valid ones, and a batch with none usable", async ({ request }) => {
  const bad = { id: "bad", mime_type: "image/png", data: "not base64!" };
  const sent = body([cover("a"), bad]);
  const first = await ok(await send(request, "extract", sent));
  expect(first.items[0].status).toBe("ready");
  expect(first.items[1]).toMatchObject({ status: "error", error: "invalid_input" });
  expect(await ok(await send(request, "extract", sent))).toEqual(first);

  // Nothing usable: nothing is claimed, so the ID still works with a good cover.
  const empty = body([bad]);
  expect((await ok(await send(request, "extract", empty))).usage).toEqual(ZERO);
  await ok(await send(request, "extract", { ...empty, items: [cover("bad", "fresh")] }));
});

test("the same ID may be used once on each endpoint", async ({ request }) => {
  const sent = body([cover("a")]);
  await ok(await send(request, "extract", sent));
  await ok(await send(request, "classify", { request_id: sent.request_id, items: [book("a", "Dune")] }));
});

test("classify: a changed genre list misses the cache", async ({ request }) => {
  const items = [book("a", "Dune")];
  await ok(await send(request, "classify", body(items)));
  const change = await request.post("/api/taxonomy", {
    headers: OWNER,
    data: { action: "add_genre", name: "Poetry", subgenre_name: "Verse" },
  });
  expect(change.status(), await change.text()).toBe(200);
  expect((await ok(await send(request, "classify", body(items)))).usage).toEqual(USED);
});
