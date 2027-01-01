import { expect, test } from "@playwright/test";

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

test("server is up and unknown routes use the error envelope", async ({ request }) => {
  const health = await request.get("/health");
  expect(await health.json()).toEqual({ status: "ok" });

  const missing = await request.get("/api/nope");
  expect(missing.status()).toBe(404);
  expect((await missing.json()).error).toMatchObject({ code: "not_found", action: "reload" });
});
