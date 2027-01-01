import { expect, test, type APIRequestContext } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };
const ID = "00000000-0000-4000-8000-0000000000";
const [NON_FICTION, FICTION, CHILDREN] = [ID + "10", ID + "20", ID + "30"];
const [BIOGRAPHY, SPECULATIVE, MANGA] = [ID + "11", ID + "21", ID + "24"];
const START = ["Non-Fiction", "Fiction", "Children’s Books"];

type Genre = { id: string; name: string; subgenres: { id: string; name: string }[] };

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

async function genres(request: APIRequestContext): Promise<Genre[]> {
  return (await (await request.get("/api/taxonomy")).json()).genres;
}

const names = (list: { name: string }[]) => list.map((item) => item.name);

const post = (request: APIRequestContext, data: object, headers: Record<string, string> = owner) =>
  request.post("/api/taxonomy", { data, headers });

/** A change that must work. The reply must be the list as stored. */
async function change(request: APIRequestContext, data: object): Promise<Genre[]> {
  const reply = await post(request, data);
  expect(reply.status(), await reply.text()).toBe(200);
  const body = await reply.json();
  expect(body.genres).toEqual(await genres(request));
  return body.genres;
}

/** A change that must fail with the shared envelope and leave the list as it was. */
async function refused(request: APIRequestContext, data: object, status: number, code: string) {
  const before = await genres(request);
  const reply = await post(request, data);
  expect(reply.status(), await reply.text()).toBe(status);
  const body = await reply.json();
  expect(Object.keys(body).sort()).toEqual(["error", "request_id"]);
  expect(body.error.code).toBe(code);
  expect(await genres(request)).toEqual(before);
}

async function save(request: APIRequestContext, title: string, subgenre_id: string) {
  const item = { receipt: crypto.randomUUID(), title, author: "", publisher: "", subgenre_id, copies: 2 };
  const data = { request_id: crypto.randomUUID(), items: [item] };
  return request.post("/api/books/save", { data, headers: owner });
}

test("everyone reads the list, only the owner changes it", async ({ request }) => {
  expect(names(await genres(request))).toEqual(START);
  const asOwner = await request.get("/api/taxonomy", { headers: owner });
  expect((await asOwner.json()).genres).toEqual(await genres(request));

  const rename = { action: "rename_genre", id: FICTION, name: "Stories" };
  for (const [token, status] of [[undefined, 401], ["nope", 401], ["stranger-token", 403]] as const) {
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const reply = await post(request, rename, headers);
    expect(reply.status()).toBe(status);
    expect((await reply.json()).error.code).toBe("unauthenticated");
    const read = await request.get("/api/taxonomy", { headers });
    expect(read.status()).toBe(token ? status : 200);
  }

  const changed = await change(request, rename);
  expect(names(changed)).toEqual(["Non-Fiction", "Stories", "Children’s Books"]);
});

test("the owner adds, renames and moves genres and sub-genres", async ({ request }) => {
  let list = await change(request, { action: "add_genre", name: " Comics ", subgenre_name: "Strips" });
  const comics = list[3];
  expect([comics.name, names(comics.subgenres)]).toEqual(["Comics", ["Strips"]]);

  list = await change(request, { action: "add_subgenre", genre_id: comics.id, name: "Zines" });
  const zines = list[3].subgenres[1].id;
  await change(request, { action: "rename_subgenre", id: zines, name: "Fanzines" });
  list = await change(request, { action: "move_subgenre", id: zines, position: 0 });
  expect(names(list[3].subgenres)).toEqual(["Fanzines", "Strips"]);
  list = await change(request, { action: "move_genre", id: comics.id, position: 0 });
  expect(names(list)).toEqual(["Comics", ...START]);
  list = await change(request, { action: "move_genre", id: comics.id, position: 99 });
  expect(names(list)).toEqual([...START, "Comics"]);
});

test("mistakes are refused and change nothing", async ({ request }) => {
  const dup = { action: "add_genre", name: " FICTION ", subgenre_name: "x" };
  await refused(request, dup, 422, "invalid_input");
  await refused(request, { action: "add_subgenre", genre_id: FICTION, name: "manga" }, 422, "invalid_input");
  await refused(request, { action: "rename_genre", id: MANGA, name: "x" }, 404, "not_found");
  await refused(request, { action: "delete_subgenre", id: FICTION }, 404, "not_found");
  await refused(request, { action: "move_genre", id: FICTION, position: 1.5 }, 422, "invalid_input");
  await refused(request, { action: "move_genre", id: FICTION, position: "1" }, 422, "invalid_input");
  await refused(request, { action: "rename_genre", id: FICTION, name: "x".repeat(121) }, 422, "invalid_input");
});

test("books are moved before a genre or sub-genre is deleted", async ({ request }) => {
  expect((await save(request, "Akira", MANGA)).status()).toBe(200);
  await refused(request, { action: "delete_subgenre", id: MANGA }, 409, "genre_in_use");
  await refused(request, { action: "delete_genre", id: FICTION }, 409, "genre_in_use");
  await refused(request, { action: "delete_genre", id: FICTION, move_books_to: SPECULATIVE }, 422, "invalid_input");
  await refused(request, { action: "delete_genre", id: FICTION, move_books_to: CHILDREN }, 404, "not_found");

  await change(request, { action: "delete_subgenre", id: MANGA, move_books_to: SPECULATIVE });
  const list = await change(request, { action: "delete_genre", id: FICTION, move_books_to: BIOGRAPHY });
  expect(names(list)).toEqual(["Non-Fiction", "Children’s Books"]);
  const books = await (await request.get("/api/books", { headers: owner })).json();
  expect(books.items).toMatchObject([
    { title: "Akira", genre_id: NON_FICTION, subgenre_id: BIOGRAPHY, copies: 2 },
  ]);
  // The book still uses the target, so it is protected in turn.
  await refused(request, { action: "delete_genre", id: NON_FICTION }, 409, "genre_in_use");
});

test("the last genre and sub-genre stay, even with requests at once", async ({ request }) => {
  const add = { action: "add_genre", name: "Comics", subgenre_name: "Strips" };
  const added = await Promise.all([1, 2, 3, 4, 5].map(() => post(request, add)));
  expect(added.map((reply) => reply.status()).sort()).toEqual([200, 422, 422, 422, 422]);

  const ids = (await genres(request)).map((genre) => genre.id);
  const deleted = await Promise.all(ids.map((id) => post(request, { action: "delete_genre", id })));
  expect(deleted.map((reply) => reply.status()).sort()).toEqual([200, 200, 200, 422]);

  const [last] = await genres(request);
  const subs = await Promise.all(
    last.subgenres.map((sub) => post(request, { action: "delete_subgenre", id: sub.id })),
  );
  expect(subs.filter((reply) => reply.status() === 422)).toHaveLength(1);
  expect((await genres(request))[0].subgenres).toHaveLength(1);
  await refused(request, { action: "delete_genre", id: last.id }, 422, "invalid_input");
});
