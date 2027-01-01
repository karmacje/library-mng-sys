import { randomUUID } from "node:crypto";

import { type APIRequestContext, type APIResponse, expect, test } from "@playwright/test";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAGCAIAAABrW6giAAAADElEQVR4nGNgoCYAAABOAAHWZzc3AAAAAElFTkSuQmCC";
const endpoints = ["extract", "classify"] as const;
type Endpoint = (typeof endpoints)[number];

function batch(endpoint: Endpoint, count = 1, requestId: string = randomUUID()) {
  const content =
    endpoint === "extract"
      ? { mime_type: "image/png", data: png }
      : { title: "Dune", author: "", publisher: "" };
  const items = Array.from({ length: count }, (_, n) => ({ id: `b${n}`, ...content }));
  return { request_id: requestId, items };
}

function send(
  request: APIRequestContext,
  endpoint: Endpoint,
  data: unknown = batch(endpoint),
  headers: Record<string, string> = {},
): Promise<APIResponse> {
  return request.post(`/api/${endpoint}`, { data, headers });
}

// The test server runs locally, where uvicorn takes the client address from X-Forwarded-For.
// That lets one test act as several visitors. The hosted app does not read this header.
const visitor = (n: number) => ({ "x-forwarded-for": `198.51.100.${n}` });

const owner = { authorization: "Bearer owner-token" };

async function statuses(replies: Promise<APIResponse>[]): Promise<number[]> {
  return (await Promise.all(replies)).map((reply) => reply.status()).sort();
}

async function expectRefused(reply: APIResponse, requestId: string) {
  expect(reply.status()).toBe(429);
  const body = await reply.json();
  expect(body).toEqual({
    request_id: requestId,
    error: {
      code: "demo_limit_reached",
      message: expect.any(String),
      action: "come_back_tomorrow",
      retry_after_seconds: expect.any(Number),
    },
  });
  expect(body.error.retry_after_seconds).toBeGreaterThanOrEqual(1);
  expect(body.error.retry_after_seconds).toBeLessThanOrEqual(86400);
}

async function expectTwoLeft(request: APIRequestContext, endpoint: Endpoint, headers = {}) {
  for (const status of [200, 200, 429]) {
    expect((await send(request, endpoint, batch(endpoint), headers)).status()).toBe(status);
  }
}

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

test("the third batch is refused and the endpoints count apart", async ({ request }) => {
  for (const endpoint of endpoints) {
    for (let n = 0; n < 2; n++) {
      const reply = await send(request, endpoint, batch(endpoint, 5));
      expect(reply.status()).toBe(200);
      expect((await reply.json()).items).toHaveLength(5);
    }
    const data = batch(endpoint);
    await expectRefused(await send(request, endpoint, data), data.request_id);
  }
});

for (const endpoint of endpoints) {
  test(`${endpoint}: refused input uses none of the allowance`, async ({ request }) => {
    const full = await send(request, endpoint, batch(endpoint, 6));
    expect((await full.json()).error.code).toBe("batch_full");
    const good = batch(endpoint);
    const bad = [
      {},
      { ...good, items: [] },
      { ...good, items: null },
      { ...good, items: [{ id: "a" }] },
      { ...good, items: [good.items[0], good.items[0]] },
      { ...good, request_id: "no" },
      { ...good, demo: false },
    ];
    for (const data of bad) {
      const reply = await send(request, endpoint, data);
      expect((await reply.json()).error.code).toBe("invalid_input");
    }
    expect((await request.get(`/api/${endpoint}`)).status()).toBe(405);
    await expectTwoLeft(request, endpoint);
  });

  test(`${endpoint}: a repeated request gets the same reply and is free`, async ({ request }) => {
    const data = batch(endpoint);
    const first = await send(request, endpoint, data);
    expect(first.status()).toBe(200);
    for (let n = 0; n < 4; n++) {
      const again = await send(request, endpoint, data);
      expect(await again.json()).toEqual(await first.json());
    }
    const changed = await send(request, endpoint, batch(endpoint, 2, data.request_id));
    expect(changed.status()).toBe(422);
    expect((await send(request, endpoint)).status()).toBe(200);
    expect((await send(request, endpoint)).status()).toBe(429);
    // Still answered after the limit is reached.
    expect(await (await send(request, endpoint, data)).json()).toEqual(await first.json());
  });

  test(`${endpoint}: many requests at once let two through`, async ({ request }) => {
    const replies = Array.from({ length: 30 }, () => send(request, endpoint));
    expect(await statuses(replies)).toEqual([200, 200, ...Array(28).fill(429)]);
  });

  test(`${endpoint}: forged headers give no new allowance`, async ({ request }) => {
    await expectTwoLeft(request, endpoint);
    for (const name of [
      "x-vercel-forwarded-for",
      "x-real-ip",
      "forwarded",
      "cf-connecting-ip",
      "true-client-ip",
    ]) {
      const value = name === "forwarded" ? "for=203.0.113.50" : "203.0.113.50";
      const reply = await send(request, endpoint, batch(endpoint), { [name]: value });
      expect(reply.status(), name).toBe(429);
    }
  });

  test(`${endpoint}: the owner has no limit and uses no demo count`, async ({ request }) => {
    for (let n = 0; n < 4; n++) {
      expect((await send(request, endpoint, batch(endpoint), owner)).status()).toBe(200);
    }
    for (const authorization of ["Bearer nope", "Bearer ", "Basic owner-token", ""]) {
      const reply = await send(request, endpoint, batch(endpoint), { authorization });
      expect(reply.status(), authorization).toBe(401);
    }
    await expectTwoLeft(request, endpoint);
    expect((await send(request, endpoint, batch(endpoint), owner)).status()).toBe(200);
  });

  test(`${endpoint}: 25 batches a day in total`, async ({ request }) => {
    for (let n = 0; n < 24; n++) {
      const reply = await send(request, endpoint, batch(endpoint), visitor(Math.floor(n / 2)));
      expect(reply.status()).toBe(200);
    }
    // One place left, ten new visitors at once.
    const replies = Array.from({ length: 10 }, (_, n) =>
      send(request, endpoint, batch(endpoint), visitor(100 + n)),
    );
    expect(await statuses(replies)).toEqual([200, ...Array(9).fill(429)]);
    const data = batch(endpoint);
    await expectRefused(await send(request, endpoint, data, visitor(200)), data.request_id);
    expect((await send(request, endpoint, batch(endpoint), owner)).status()).toBe(200);
    // The other endpoint has its own total.
    const other = endpoint === "extract" ? "classify" : "extract";
    expect((await send(request, other)).status()).toBe(200);
  });
}
