import { expect, test } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };
const FICTION = "00000000-0000-4000-8000-000000000020";

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

test("the owner changes the genre list and a visitor sees it", async ({ request }) => {
  const rename = { action: "rename_genre", id: FICTION, name: "Stories" };
  const refused = await request.post("/api/taxonomy", { data: rename });
  expect(refused.status()).toBe(401);

  const changed = await request.post("/api/taxonomy", { data: rename, headers: owner });
  expect(changed.status()).toBe(200);

  const list = await (await request.get("/api/taxonomy")).json();
  expect(list).toEqual(await changed.json());
  expect(list.genres.map((genre: { name: string }) => genre.name)).toEqual([
    "Non-Fiction",
    "Stories",
    "Children’s Books",
  ]);
});
