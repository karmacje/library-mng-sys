import { randomUUID } from "node:crypto";

import { type APIRequestContext, expect, test } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };
const stranger = { Authorization: "Bearer stranger-token" };

const book = (id: string, title: string, author = "") => ({ id, title, author, publisher: "" });
const books = (count: number) => Array.from({ length: count }, (_, n) => book(`b${n}`, `Book ${n}`));

const classify = (request: APIRequestContext, items: unknown, headers: Record<string, string> = {}) =>
  request.post("/api/classify", { headers, data: { request_id: randomUUID(), items } });

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

async function subgenres(request: APIRequestContext) {
  const response = await classify(request, [book("a", "Dune")], owner);
  const [row] = (await response.json()).items;
  return { genre_id: row.genre_id, subgenre_id: row.subgenre_id };
}

test("owner sorts a batch and a repeated book is a batch duplicate", async ({ request }) => {
  const request_id = randomUUID();
  const items = [book("a", "Dune", "Herbert"), book("b", "Emma"), book("c", " DUNE ", "herbert")];
  const response = await request.post("/api/classify", { headers: owner, data: { request_id, items } });
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.request_id).toBe(request_id);
  expect(body.usage).toEqual({ input_tokens: 100, output_tokens: 10 });
  const sorted = {
    status: "ready",
    genre_id: expect.any(String),
    subgenre_id: expect.any(String),
    confidence: 0.9,
  };
  expect(body.items).toEqual([
    { id: "a", ...sorted, duplicate: null },
    { id: "b", ...sorted, duplicate: null },
    { id: "c", ...sorted, duplicate: { type: "batch", of: "a" } },
  ]);
});

test("demo gets the same shape, and blank titles are never duplicates", async ({ request }) => {
  const items = [book("a", "Dune"), book("b", "dune"), book("c", ""), book("d", "")];
  const response = await classify(request, items);
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.items.map((row: { id: string }) => row.id)).toEqual(["a", "b", "c", "d"]);
  expect(body.items.map((row: { duplicate: unknown }) => row.duplicate)).toEqual([
    null,
    { type: "batch", of: "a" },
    null,
    null,
  ]);
  // The owner's genre list is the one demo was sorted into.
  expect(body.items[0]).toMatchObject(await subgenres(request));
});

test("owner takes 30 books and demo 5, one more is refused", async ({ request }) => {
  for (const [headers, limit] of [[owner, 30], [{}, 5]] as const) {
    const full = await classify(request, books(limit), headers);
    expect(full.status()).toBe(200);
    expect((await full.json()).items).toHaveLength(limit);
    const over = await classify(request, books(limit + 1), headers);
    expect(over.status()).toBe(422);
    expect((await over.json()).error).toMatchObject({ code: "batch_full", action: "scan_this_batch" });
  }
});

test("a bad token or a stranger is refused, not treated as demo", async ({ request }) => {
  const cases = [
    [{ Authorization: "Bearer wrong" }, 401],
    [{ Authorization: "Basic owner-token" }, 401],
    [{ Authorization: "" }, 401],
    [stranger, 403],
  ] as const;
  for (const [headers, status] of cases) {
    const response = await classify(request, [book("a", "Dune")], headers);
    expect(response.status()).toBe(status);
    expect((await response.json()).error).toMatchObject({ code: "unauthenticated", action: "sign_in" });
  }
});

test("invalid bodies are refused without echoing what was sent", async ({ request }) => {
  const secret = "SECRET-TITLE";
  const good = book("a", secret);
  const bodies = [
    [],
    [good, good],
    [{ ...good, id: "a b" }],
    [{ ...good, title: secret.repeat(100) }],
    [{ ...good, author: null }],
    [{ id: "a", title: secret }],
    [{ ...good, genre_id: secret }],
    [{ ...good, title: `${secret}\u0000` }],
    secret,
  ].map((items) => JSON.stringify({ request_id: randomUUID(), items }));
  bodies.push(`{"items": "${secret}`, "null", "");
  for (const data of bodies) {
    const response = await request.post("/api/classify", {
      headers: { ...owner, "Content-Type": "application/json" },
      data: Buffer.from(data),
    });
    const text = await response.text();
    expect(response.status(), data.slice(0, 80)).toBe(422);
    expect(JSON.parse(text).error).toMatchObject({ code: "invalid_input", action: "fix_input" });
    expect(text).not.toContain(secret);
  }
  // Too deeply nested to parse.
  const deep = await request.post("/api/classify", {
    headers: { ...owner, "Content-Type": "application/json" },
    data: Buffer.from("[".repeat(100_000)),
  });
  expect(deep.status()).toBe(422);
  expect((await deep.json()).error.code).toBe("invalid_input");
  const wrong = await request.get("/api/classify");
  expect(wrong.status()).toBe(405);
  expect((await wrong.json()).error.code).toBe("invalid_input");
});
