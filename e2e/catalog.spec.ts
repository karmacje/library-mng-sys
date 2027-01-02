import { randomUUID } from "node:crypto";
import { type APIRequestContext, type APIResponse, expect, test } from "@playwright/test";

const owner = { Authorization: "Bearer owner-token" };
const stranger = { Authorization: "Bearer stranger-token" };

const FICTION = "00000000-0000-4000-8000-000000000020";
const SPECULATIVE = "00000000-0000-4000-8000-000000000021";
const MANGA = "00000000-0000-4000-8000-000000000024";
const NON_FICTION = "00000000-0000-4000-8000-000000000010";
const HISTORY = "00000000-0000-4000-8000-000000000011";

function row(title: string, extra: object = {}) {
  const book = { title, author: "", publisher: "", subgenre_id: SPECULATIVE, copies: 1 };
  return { receipt: randomUUID(), ...book, ...extra };
}

async function save(request: APIRequestContext, ...items: ReturnType<typeof row>[]) {
  const body = { request_id: randomUUID(), items };
  const reply = await request.post("/api/books/save", { headers: owner, data: body });
  expect(reply.status()).toBe(200);
  const ids: string[] = (await reply.json()).items.map((item: { book_id: string }) => item.book_id);
  return { body, ids };
}

async function list(request: APIRequestContext, params: Record<string, string | number> = {}) {
  const reply = await request.get("/api/books", { headers: owner, params });
  expect(reply.status()).toBe(200);
  return reply.json();
}

async function titles(request: APIRequestContext, params: Record<string, string | number> = {}) {
  return (await list(request, params)).items.map((book: { title: string }) => book.title);
}

async function refused(reply: APIResponse, status: number, code: string) {
  expect(reply.status()).toBe(status);
  const body = await reply.json();
  expect(body.request_id).toBeTruthy();
  expect(body.error.code).toBe(code);
  return body.error;
}

test.beforeEach(async ({ request }) => {
  expect((await request.post("/__test/reset")).ok()).toBe(true);
});

test("search, filter, sort and page", async ({ request }) => {
  await save(
    request,
    row("Élan 100%", { author: "Ann_Lee", publisher: "Viking", copies: 3, subgenre_id: MANGA }),
    row("Rome", { author: "Mary Beard", publisher: "Viking", subgenre_id: HISTORY }),
    ...Array.from({ length: 25 }, (_, i) => row(`Book ${String(i).padStart(2, "0")}`)),
  );

  expect(await titles(request, { q: "ÉLAN" })).toEqual(["Élan 100%"]);
  expect(await titles(request, { q: "%" })).toEqual(["Élan 100%"]);
  expect(await titles(request, { q: "_" })).toEqual(["Élan 100%"]);
  expect(await titles(request, { q: "viking", genre_id: NON_FICTION })).toEqual(["Rome"]);
  expect(await titles(request, { subgenre_id: MANGA })).toEqual(["Élan 100%"]);
  expect((await titles(request, { sort: "copies" })).slice(0, 2)).toEqual(["Élan 100%", "Book 00"]);

  expect(await list(request)).toMatchObject({ total: 27, page: 1, pages: 2 });
  const last = await list(request, { page: 50 });
  expect(last).toMatchObject({ total: 27, page: 2, pages: 2 });
  expect(last.items).toHaveLength(3);
  expect(await list(request, { q: "nothing", page: 9 })).toEqual({
    items: [],
    total: 0,
    copies: 0,
    page: 1,
    pages: 1,
  });
  await refused(await request.get("/api/books?page=0", { headers: owner }), 422, "invalid_input");
  await refused(await request.get("/api/books?nope=1", { headers: owner }), 422, "invalid_input");
});

test("edit a book, with duplicate and missing cases", async ({ request }) => {
  const { ids } = await save(request, row("Dune"), row("Emma", { author: "Jane Austen" }));
  const url = `/api/books/${ids[0]}`;

  const changed = await request.patch(url, {
    headers: owner,
    data: { title: " Dune II ", copies: 4, subgenre_id: HISTORY },
  });
  expect(changed.status()).toBe(200);
  expect(await changed.json()).toMatchObject({
    id: ids[0],
    title: "Dune II",
    copies: 4,
    genre_id: NON_FICTION,
    subgenre_id: HISTORY,
  });

  const clash = await request.patch(url, {
    headers: owner,
    data: { title: "EMMA", author: "jane  austen" },
  });
  const error = await refused(clash, 409, "duplicate");
  expect(error.action).toBe("choose_duplicate_action");
  expect(error.items.map((item: { book: { id: string } }) => item.book.id)).toEqual([ids[1]]);

  const data = { copies: 2 };
  const missing = `/api/books/${randomUUID()}`;
  await refused(await request.patch(missing, { headers: owner, data }), 404, "not_found");
  await refused(await request.patch(url, { headers: owner, data: {} }), 422, "invalid_input");
  await refused(
    await request.patch(url, { headers: owner, data: { title: null } }),
    422,
    "invalid_input",
  );
  expect(await titles(request)).toEqual(["Dune II", "Emma"]);
});

test("a deleted book stays deleted when the save is retried", async ({ request }) => {
  const { body, ids } = await save(request, row("Dune"));
  const url = `/api/books/${ids[0]}`;

  expect((await request.delete(url, { headers: owner })).status()).toBe(204);
  await refused(await request.delete(url, { headers: owner }), 404, "not_found");

  const retried = await request.post("/api/books/save", { headers: owner, data: body });
  expect((await retried.json()).items).toEqual([
    { receipt: body.items[0].receipt, result: "already_saved", book_id: null },
  ]);
  expect(await titles(request)).toEqual([]);
});

test("export is quoted CSV that runs no formula", async ({ request }) => {
  await save(
    request,
    row('=HYPERLINK("x")', { author: "+1", publisher: "@a", copies: 2, subgenre_id: MANGA }),
    row('Say "é", 本', { author: "-2", subgenre_id: HISTORY }),
  );

  const reply = await request.get("/api/books/export", { headers: owner });
  expect(reply.status()).toBe(200);
  expect(reply.headers()["content-type"]).toBe("text/csv; charset=utf-8");
  expect(reply.headers()["content-disposition"]).toBe('attachment; filename="catalog.csv"');
  expect(await reply.body()).toEqual(
    Buffer.from(
      '\uFEFF"title","author","publisher","copies","genre","sub_genre"\r\n' +
        '"\'=HYPERLINK(""x"")","\'+1","\'@a","2","Fiction","Manga"\r\n' +
        '"Say ""é"", 本","\'-2","","1","Non-Fiction","Biography, History & Society"\r\n',
    ),
  );

  const filtered = await request.get("/api/books/export", {
    headers: owner,
    params: { genre_id: FICTION },
  });
  expect((await filtered.text()).split("\r\n")).toHaveLength(3); // header, one book, end
});

test("demo and other accounts are refused everywhere", async ({ request }) => {
  const { ids } = await save(request, row("Dune"));
  const calls = [
    ["GET", "/api/books"],
    ["GET", "/api/books/export"],
    ["PATCH", `/api/books/${ids[0]}`],
    ["DELETE", `/api/books/${ids[0]}`],
  ];
  for (const [method, url] of calls) {
    const data = method === "PATCH" ? { copies: 9 } : undefined;
    await refused(await request.fetch(url, { method, data }), 401, "unauthenticated");
    const other = await request.fetch(url, { method, data, headers: stranger });
    await refused(other, 403, "unauthenticated");
    const bad = { Authorization: "Bearer nope" };
    await refused(await request.fetch(url, { method, data, headers: bad }), 401, "unauthenticated");
  }
  expect((await list(request)).items).toMatchObject([{ title: "Dune", copies: 1 }]);
});
