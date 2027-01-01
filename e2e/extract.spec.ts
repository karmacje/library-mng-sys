import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect, test } from "@playwright/test";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAMCAIAAADQ/GvKAAAAFElEQVR4nGOssJFjwAaYsIqOaAkABBkA6pOpQfgAAAAASUVORK5CYII=";
const WEBP = "UklGRjYAAABXRUJQVlA4ICoAAACwAQCdASoIAAwAAUAmJZgCdLoABDAAAP7z32fra9t4ZQf/EOdDnQ5kkAA=";
const OWNER = { Authorization: "Bearer owner-token" };

const png = (id: string) => ({ id, mime_type: "image/png", data: PNG });
const covers = (n: number) => Array.from({ length: n }, (_, i) => png(`c${i}`));
const batch = (items: object[]) => ({ request_id: randomUUID(), items });

async function send(request: APIRequestContext, data: object, headers: Record<string, string> = {}) {
  const response = await request.post("/api/extract", { data, headers });
  return { status: response.status(), body: await response.json() };
}

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

test("owner reads several covers in input order", async ({ request }) => {
  const sent = batch([png("b"), { id: "a", mime_type: "image/webp", data: WEBP }, png("c")]);
  const { status, body } = await send(request, sent, OWNER);
  expect(status).toBe(200);
  expect(body.request_id).toBe(sent.request_id);
  expect(body.items.map((item: { id: string }) => item.id)).toEqual(["b", "a", "c"]);
  expect(body.items[1]).toMatchObject({ status: "ready", title: "Title a", author: "Author a" });
  expect(body.usage).toEqual({ input_tokens: 100, output_tokens: 10 });
});

test("demo reads five covers and six are refused", async ({ request }) => {
  const full = await send(request, batch(covers(6)));
  expect(full.status).toBe(422);
  expect(full.body.error.code).toBe("batch_full");
  const five = await send(request, batch(covers(5)));
  expect(five.status).toBe(200);
  expect(five.body.items).toHaveLength(5);
});

test("the third demo batch of the day is refused", async ({ request }) => {
  for (let i = 0; i < 2; i++) expect((await send(request, batch(covers(1)))).status).toBe(200);
  const { status, body } = await send(request, batch(covers(1)));
  expect(status).toBe(429);
  expect(body.error).toMatchObject({ code: "demo_limit_reached", action: "come_back_tomorrow" });
  expect(body.error.retry_after_seconds).toBeGreaterThan(0);
});

test("a broken cover fails alone", async ({ request }) => {
  const broken = { id: "bad", mime_type: "image/png", data: PNG.slice(0, 40) };
  const { status, body } = await send(request, batch([png("a"), broken, png("z")]), OWNER);
  expect(status).toBe(200);
  expect(body.items.map((item: { status: string }) => item.status)).toEqual(["ready", "error", "ready"]);
  expect(body.items[1]).toMatchObject({ id: "bad", error: "invalid_input", title: "" });
});

test("a cover over 600 KB and a body over 4 MB are too large", async ({ request }) => {
  const big = { ...png("big"), data: Buffer.alloc(600 * 1024 + 1).toString("base64") };
  const huge = { ...png("huge"), data: "A".repeat(4 * 1024 * 1024) };
  for (const items of [[png("a"), big], [huge]]) {
    const { status, body } = await send(request, batch(items), OWNER);
    expect(status).toBe(413);
    expect(body.error.code).toBe("too_large");
  }
});

test("a bad token is refused and never treated as demo", async ({ request }) => {
  for (const authorization of ["Bearer nope", "Bearer ", "Basic owner-token", ""]) {
    const { status, body } = await send(request, batch(covers(1)), { Authorization: authorization });
    expect(status).toBe(401);
    expect(body.error.code).toBe("unauthenticated");
  }
  expect((await send(request, batch(covers(1)), { Authorization: "Bearer stranger-token" })).status).toBe(403);
});

test("a repeated request gets the same reply and a changed one is refused", async ({ request }) => {
  const sent = batch(covers(2));
  const first = await send(request, sent);
  expect(first.status).toBe(200);
  // Repeats are not counted against the demo cap of two.
  for (let i = 0; i < 3; i++) expect(await send(request, sent)).toEqual(first);
  const changed = await send(request, { ...sent, items: covers(1) });
  expect(changed.status).toBe(422);
  expect(changed.body.error.code).toBe("invalid_input");
});
