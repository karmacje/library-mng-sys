import { randomUUID } from "node:crypto";

import { type APIRequestContext, type APIResponse, expect, test } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };

// Three different 1x1 PNGs, so that each cover is its own book.
const covers = [
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
].map((data, n) => ({ id: `cover-${n + 1}`, mime_type: "image/png", data }));

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

async function ok(response: APIResponse) {
  expect(response.status(), await response.text()).toBe(200);
  return response.json();
}

async function refused(response: APIResponse, status: number, code: string) {
  expect(response.status(), `${response.url()} ${await response.text()}`).toBe(status);
  const { error } = await response.json();
  expect(error.code).toBe(code);
  return error;
}

/** Extract the covers, then sort what came back. */
async function scan(request: APIRequestContext, headers: Record<string, string> = {}) {
  const read = await ok(
    await request.post("/api/extract", { headers, data: { request_id: randomUUID(), items: covers } }),
  );
  const found = read.items.map(({ id, title, author, publisher }: any) => ({ id, title, author, publisher }));
  const sorted = await ok(
    await request.post("/api/classify", { headers, data: { request_id: randomUUID(), items: found } }),
  );
  return { read: read.items, found, sorted: sorted.items };
}

const rows = (found: any[], sorted: any[]) =>
  found.map(({ title, author, publisher }, n) => ({
    receipt: randomUUID(),
    title,
    author,
    publisher,
    subgenre_id: sorted[n].subgenre_id,
    copies: 1,
    duplicate_action: null as string | null,
  }));

const catalog = async (request: APIRequestContext, query = "") =>
  ok(await request.get(`/api/books${query}`, { headers: owner }));

const save = (request: APIRequestContext, items: unknown[], headers: Record<string, string> = owner) =>
  request.post("/api/books/save", { headers, data: { request_id: randomUUID(), items } });

test("owner: scan, save, rescan, edit, export and delete", async ({ request }) => {
  const { genres } = await ok(await request.get("/api/taxonomy", { headers: owner }));

  const first = await scan(request, owner);
  expect(first.read.map((r: any) => r.status)).toEqual(["ready", "ready", "ready"]);
  expect(first.sorted.map((r: any) => r.duplicate)).toEqual([null, null, null]);

  const books = rows(first.found, first.sorted);
  const saved = await ok(await save(request, books));
  expect(saved.items.map((r: any) => r.result)).toEqual(["created", "created", "created"]);

  let list = await catalog(request);
  expect(list).toMatchObject({ total: 3, page: 1, pages: 1 });
  for (const [n, book] of list.items.entries()) {
    const { genre_id, subgenre_id } = first.sorted[n];
    expect(book).toMatchObject({ title: books[n].title, copies: 1, genre_id, subgenre_id });
    const genre = genres.find((g: any) => g.id === genre_id);
    expect(book.genre).toBe(genre.name);
    expect(book.subgenre).toBe(genre.subgenres.find((s: any) => s.id === subgenre_id).name);
  }

  const again = await scan(request, owner);
  expect(again.sorted.map((r: any) => r.duplicate.type)).toEqual(["catalog", "catalog", "catalog"]);
  expect(again.sorted[0].duplicate.book).toEqual(list.items[0]);

  // One new book next to an undecided duplicate: neither may be saved.
  const undecided = rows(again.found, again.sorted)[0];
  const fresh = { ...undecided, receipt: randomUUID(), title: "Brand New" };
  const error = await refused(await save(request, [fresh, undecided]), 409, "duplicate");
  expect(error.action).toBe("choose_duplicate_action");
  expect(error.items).toEqual([{ receipt: undecided.receipt, book: list.items[0] }]);
  expect(await catalog(request)).toEqual(list);

  const copy = { ...undecided, duplicate_action: "add_copy" };
  const added = await ok(await save(request, [copy]));
  expect(added.items).toEqual([{ receipt: copy.receipt, result: "copies_added", book_id: saved.items[0].book_id }]);
  const retried = await ok(await save(request, [copy]));
  expect(retried.items).toEqual([{ ...added.items[0], result: "already_saved" }]);
  list = await catalog(request);
  expect(list.total).toBe(3);
  expect(list.items.map((b: any) => b.copies)).toEqual([2, 1, 1]);

  const id = saved.items[0].book_id;
  const changes = { title: "=Edited Title", author: "New Author", copies: 5 };
  const edited = await ok(await request.patch(`/api/books/${id}`, { headers: owner, data: changes }));
  expect(edited).toEqual({ ...list.items[0], ...changes });
  expect((await catalog(request, "?q=edited%20title")).items).toEqual([edited]);

  const csv = await request.get("/api/books/export", { headers: owner });
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain('"title","author","publisher","copies","genre","sub_genre"\r\n');
  // A leading = is quoted so that Excel does not run it.
  expect(text).toContain(
    `"'=Edited Title","New Author","${edited.publisher}","5","${edited.genre}","${edited.subgenre}"`,
  );

  expect((await request.delete(`/api/books/${id}`, { headers: owner })).status()).toBe(204);
  expect((await catalog(request)).items.map((b: any) => b.id)).not.toContain(id);
  await refused(await request.delete(`/api/books/${id}`, { headers: owner }), 404, "not_found");
  // A late retry of the first save must not bring the book back.
  const late = await ok(await save(request, books));
  expect(late.items[0]).toEqual({ receipt: books[0].receipt, result: "already_saved", book_id: null });
  expect((await catalog(request)).total).toBe(2);
});

test("demo: two batches, then refused, and the owner's data stays untouched", async ({ request }) => {
  const first = await scan(request);
  expect(first.sorted).toHaveLength(3);
  await scan(request);

  const calls = [
    ["/api/extract", covers],
    ["/api/classify", first.found],
  ] as const;
  for (const [url, items] of calls) {
    const six = [0, 1, 2, 3, 4, 5].map((n) => ({ ...items[0], id: `item-${n}` }));
    await refused(await request.post(url, { data: { request_id: randomUUID(), items: six } }), 422, "batch_full");
    const third = await request.post(url, { data: { request_id: randomUUID(), items } });
    const error = await refused(third, 429, "demo_limit_reached");
    expect(error.action).toBe("come_back_tomorrow");
    expect(error.retry_after_seconds).toBeGreaterThan(0);
  }

  const book = `/api/books/${randomUUID()}`;
  for (const response of [
    await request.get("/api/books"),
    await request.get("/api/books/export"),
    await request.patch(book, { data: { copies: 2 } }),
    await request.delete(book),
    await save(request, rows(first.found, first.sorted), {}),
  ]) {
    await refused(response, 401, "unauthenticated");
  }
  expect((await catalog(request)).total).toBe(0);
});

test("genre change after saving: move the books, then delete", async ({ request }) => {
  const post = (data: object, headers: Record<string, string> = owner) =>
    request.post("/api/taxonomy", { headers, data });

  const { found, sorted } = await scan(request, owner);
  await ok(await save(request, rows(found, sorted)));
  const { genres } = await ok(await request.get("/api/taxonomy"));
  const used = sorted[0].genre_id;
  const other = genres.find((g: any) => g.id !== used);
  const target = other.subgenres[0];

  await refused(await post({ action: "delete_genre", id: used }, {}), 401, "unauthenticated");
  await refused(await post({ action: "delete_genre", id: used }), 409, "genre_in_use");
  const after = await ok(await post({ action: "delete_genre", id: used, move_books_to: target.id }));
  expect(after.genres.map((g: any) => g.id)).not.toContain(used);

  const list = await catalog(request);
  expect(list.total).toBe(3);
  for (const book of list.items) {
    expect(book).toMatchObject({ genre_id: other.id, genre: other.name, subgenre_id: target.id, subgenre: target.name });
  }
});
