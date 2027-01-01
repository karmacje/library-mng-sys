// The fake Gemini that the browser tests steer: POST and GET /__test/ai.
import { randomUUID } from "node:crypto";

import { type APIRequestContext, expect, test } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAMCAIAAADQ/GvKAAAAFElEQVR4nGOssJFjwAaYsIqOaAkABBkA6pOpQfgAAAAASUVORK5CYII=";

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

const queue = (request: APIRequestContext, data: object) => request.post("/__test/ai", { data });
const counts = async (request: APIRequestContext) => (await request.get("/__test/ai")).json();

async function extract(request: APIRequestContext, ids = ["a", "b", "c"]) {
  const items = ids.map((id) => ({ id, mime_type: "image/png", data: PNG }));
  const data = { request_id: randomUUID(), skip_cache: true, items };
  const reply = await request.post("/api/extract", { headers: owner, data });
  return { status: reply.status(), ...(await reply.json()) };
}

test("rows change the automatic answer by position, for one call", async ({ request }) => {
  const rows = [{}, { status: "unreadable", title: "" }, { field_confidence: { author: 0.5 } }, { title: "extra" }];
  expect(await (await queue(request, { rows })).json()).toEqual({ calls: 0, queued: 1 });

  const { items } = await extract(request);
  expect(items.map((item: any) => item.status)).toEqual(["ready", "unreadable", "needs_attention"]);
  expect(items[2]).toMatchObject({ title: "Title c", field_confidence: { title: 0.95, author: 0.5, publisher: 0.95 } });
  expect(await counts(request)).toEqual({ calls: 1, queued: 0 });
  expect((await extract(request)).items.map((item: any) => item.status)).toEqual(["ready", "ready", "ready"]);
  expect(await counts(request)).toEqual({ calls: 2, queued: 0 });
});

test("genres can be changed too", async ({ request }) => {
  const { genres } = await (await request.get("/api/taxonomy")).json();
  const last = genres.at(-1).subgenres.at(-1).id;
  await queue(request, { rows: [{ subgenre_id: last }, { confidence: 0.5 }] });
  const items = ["a", "b"].map((id) => ({ id, title: `Book ${id}`, author: "", publisher: "" }));
  const data = { request_id: randomUUID(), items };
  const reply = await (await request.post("/api/classify", { headers: owner, data })).json();
  expect(reply.items[0]).toMatchObject({ status: "ready", subgenre_id: last });
  expect(reply.items[1]).toMatchObject({ status: "needs_attention", confidence: 0.5 });
});

test("an error is one call, and comes back with its waiting time", async ({ request }) => {
  await queue(request, { error: "rate_limited", retry_after_seconds: 2 });
  await queue(request, { error: "timeout" });
  await queue(request, { error: "refused" });
  await queue(request, { rows: [{ status: "broken" }] });

  expect(await extract(request)).toMatchObject({ status: 429, error: { code: "rate_limited", retry_after_seconds: 2 } });
  expect(await extract(request)).toMatchObject({ status: 504, error: { code: "timeout" } });
  expect((await extract(request)).items.map((item: any) => item.error)).toEqual(["refused", "refused", "refused"]);
  const { items } = await extract(request);
  expect(items.map((item: any) => item.status)).toEqual(["error", "ready", "ready"]);
  expect(items[0].error).toBe("invalid_model_reply");
  expect(await counts(request)).toEqual({ calls: 4, queued: 0 });
});

test("a delay slows one call, and a wrong entry is refused", async ({ request }) => {
  await queue(request, { delay_ms: 700 });
  const started = Date.now();
  await extract(request);
  expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  for (const entry of [{ error: "nope" }, { row: [] }]) expect((await queue(request, entry)).status()).toBe(422);
});

test("reset empties the queue and the count", async ({ request }) => {
  await extract(request);
  await queue(request, { error: "timeout" });
  await request.post("/__test/reset");
  expect(await counts(request)).toEqual({ calls: 0, queued: 0 });
  expect((await extract(request)).status).toBe(200);
});
