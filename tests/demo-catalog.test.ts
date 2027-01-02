import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { newRow, type Row } from "@/lib/batch";
import type { Filter } from "@/lib/catalog-source";
import { demoCatalog, saveDemoRows, withDemoBooks } from "@/lib/demo-catalog";
import { database, deleteAll } from "@/lib/drafts";
import type { ClassifyItem, Genre } from "@/lib/types";

const genre = (id: string, name: string, ...subgenres: [string, string][]): Genre => ({
  id,
  name,
  subgenres: subgenres.map(([id, name]) => ({ id, name })),
});
const GENRES = [genre("g1", "Fiction", ["fantasy", "Fantasy"], ["crime", "Crime"]), genre("g2", "Comics", ["manga", "Manga"])];

const catalog = demoCatalog(GENRES);
const row = (title: string, values: Partial<Row> = {}) => newRow({ title, read: "ok", subgenreId: "fantasy", ...values });
const save = (...rows: Row[]) => saveDemoRows(rows, GENRES);
const titles = async (filter: Filter = {}) => (await catalog.list(filter)).items.map((book) => book.title);
const all = async () => (await catalog.list({})).items.map(({ title, copies }) => [title, copies]);
const bookOf = async (title: string) => (await catalog.list({})).items.find((book) => book.title === title)!;

beforeEach(() => deleteAll("demo"));
afterEach(() => void vi.restoreAllMocks());

describe("same rules", () => {
  test("search is literal, ignores case and looks at all three texts", async () => {
    await save(
      row("100%_ sure"),
      row("1000 sure"),
      row("Dune", { author: "Frank HERBERT", publisher: 'The "Ace"' }),
      row("Café"),
    );
    expect(await titles({ q: "100%_" })).toEqual(["100%_ sure"]);
    expect(await titles({ q: " herbert " })).toEqual(["Dune"]);
    expect(await titles({ q: "HERBERT" })).toEqual(["Dune"]);
    expect(await titles({ q: '"ace"' })).toEqual(["Dune"]);
    expect(await titles({ q: "cafe\u0301" })).toEqual(["Café"]); // composed, as the server does it
    expect(await titles({ q: "dune frank" })).toEqual(["Dune"]);
    expect(await titles({ q: "nothing" })).toEqual([]);
  });

  test("filters, and both sorts", async () => {
    await save(
      row("b", { copies: 2 }),
      row("A", { copies: 2, subgenreId: "crime" }),
      row("c", { copies: 9, subgenreId: "manga" }),
    );
    expect(await titles()).toEqual(["A", "b", "c"]);
    expect(await titles({ sort: "copies" })).toEqual(["c", "A", "b"]);
    expect(await titles({ genre_id: "g1" })).toEqual(["A", "b"]);
    expect(await titles({ genre_id: "g1", subgenre_id: "crime", q: "a" })).toEqual(["A"]);
    expect(await titles({ genre_id: "g2", subgenre_id: "crime" })).toEqual([]);
  });

  test("equal titles are in the order of their IDs", async () => {
    await save(...["1", "2", "3", "4"].map((author) => row("Same", { author })));
    const ids = (await catalog.list({})).items.map((book) => book.id);
    expect(ids).toEqual(ids.toSorted());
  });

  test("24 on a page, and the last page when there is no such page", async () => {
    await save(...Array.from({ length: 25 }, (_, n) => row(`Book ${String(n).padStart(2, "0")}`)));
    expect(await catalog.list({})).toMatchObject({ total: 25, page: 1, pages: 2, items: { length: 24 } });
    const last = { total: 25, page: 2, pages: 2, items: [{ title: "Book 24" }] };
    expect(await catalog.list({ page: 2 })).toMatchObject(last);
    expect(await catalog.list({ page: 9 })).toMatchObject(last);
    await catalog.edit((await bookOf("Book 01")).id, { copies: 4 });
    expect(await catalog.list({ page: 2 })).toMatchObject({ total: 25, copies: 28 }); // of both pages
    await catalog.remove((await bookOf("Book 00")).id);
    expect(await catalog.list({ page: 2 })).toMatchObject({ total: 24, page: 1, pages: 1 });
    expect(await catalog.list({ q: "none" })).toEqual({ items: [], total: 0, copies: 0, page: 1, pages: 1 });
  });

  test("the names of genres are those of now", async () => {
    await save(row("Dune"), row("Emma", { subgenreId: "crime" }));
    const now = demoCatalog([genre("g1", "Novels", ["fantasy", "Magic"])]);
    const { items } = await now.list({});
    expect(items.map((book) => [book.genre, book.subgenre])).toEqual([["Novels", "Magic"], ["Fiction", "Crime"]]);
  });

  test("no photos, also in Books from before there were any", async () => {
    await save(row("Dune"));
    const db = await database();
    const { id, receipts, books } = (await db.get("demo_books", "catalog"))!;
    const old = books.map((book) => ({ ...book, photos: undefined as unknown as string[] }));
    await db.put("demo_books", { id, receipts, books: old });
    expect((await bookOf("Dune")).photos).toEqual([]);
  });

  test("edit", async () => {
    await save(row("Dune", { copies: 2 }), row("Emma"));
    const { id } = await bookOf("Dune");
    const edited = { id, title: "Dune II", copies: 5, genre_id: "g2", genre: "Comics", subgenre_id: "manga", subgenre: "Manga" };
    expect(await catalog.edit(id, { title: "  Dune II ", copies: 5, subgenre_id: "manga" })).toMatchObject(edited);
    expect(await bookOf("Dune II")).toMatchObject(edited);

    // Into another Book, which comes with the error. Its own text in other capitals is no other Book.
    const conflict = { code: "duplicate", status: 409, items: [{ book: { title: "Emma", copies: 1 } }] };
    await expect(catalog.edit(id, { title: " EMMA", copies: 7 })).rejects.toMatchObject(conflict);
    expect(await bookOf("Dune II")).toMatchObject({ copies: 5 });
    await catalog.edit(id, { title: "DUNE II" });

    await expect(catalog.edit(id, { title: " \u3000" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(catalog.edit(id, { copies: 0 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(catalog.edit(id, { subgenre_id: "gone" })).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(catalog.edit("gone", { copies: 1 })).rejects.toMatchObject({ code: "not_found" });
    expect(await all()).toEqual([["DUNE II", 5], ["Emma", 1]]);
  });

  test("delete", async () => {
    await save(row("Dune"), row("Emma"));
    const { id } = await bookOf("Dune");
    await catalog.remove(id);
    expect(await all()).toEqual([["Emma", 1]]);
    await expect(catalog.remove(id)).rejects.toMatchObject({ code: "not_found" });
  });

  test("there is no export", () => expect(catalog.exportCsv).toBeUndefined());

  test("a book of the demo Catalog is found after a classify, and keeps its genre", async () => {
    await save(row("Dune", { author: "Herbert", subgenreId: "manga" }));
    const answer = (id: string): ClassifyItem => ({
      id,
      status: "needs_attention",
      genre_id: "g1",
      subgenre_id: "crime",
      confidence: 0.2,
      duplicate: null,
    });
    const asked = [
      { id: "1", title: "DUNE ", author: "herbert", publisher: "" },
      { id: "2", title: "Dune", author: "", publisher: "" },
    ];
    const [same, other] = await withDemoBooks(asked, [answer("1"), answer("2")]);
    expect(same).toMatchObject({ status: "ready", subgenre_id: "manga", duplicate: { type: "catalog", book: { title: "Dune" } } });
    expect(other).toEqual(answer("2"));
  });
});

describe("all or nothing", () => {
  test("an undecided duplicate refuses everything, and is named", async () => {
    await save(row("Dune"));
    const [first, second] = [row("Emma"), row("dune")];
    const conflict = { code: "duplicate", status: 409, items: [{ receipt: second.receipt, book: { title: "Dune", copies: 1 } }] };
    await expect(save(first, second)).rejects.toMatchObject(conflict);
    expect(await all()).toEqual([["Dune", 1]]);
    // The receipt of the refused save was not kept either.
    const results = await save(first, { ...second, action: "add_copy", copies: 3, subgenreId: "manga" });
    expect(results.map((one) => one.result)).toEqual(["created", "copies_added"]);
    expect(await all()).toEqual([["Dune", 4], ["Emma", 1]]);
    expect(await bookOf("Dune")).toMatchObject({ subgenre_id: "fantasy" });
  });

  test("the same book twice in one batch", async () => {
    await expect(save(row("Dune"), row("DUNE"))).rejects.toMatchObject({ code: "duplicate" });
    await save(row("Dune"), row("DUNE", { action: "add_copy", copies: 2 }));
    expect(await all()).toEqual([["Dune", 3]]);
  });

  test("a genre that is gone, a blank title and wrong copies", async () => {
    await expect(save(row("Dune"), row("Emma", { subgenreId: "gone" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(save(row("Dune"), row(" "))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(save(row("Dune"), row("Emma", { copies: 0 }))).rejects.toMatchObject({ code: "invalid_input" });
    expect(await all()).toEqual([]);
  });

  test("a full storage", async () => {
    await save(row("Dune"));
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(save(row("Emma"))).rejects.toMatchObject({ message: "The storage of this browser is full." });
    put.mockRestore();
    expect(await all()).toEqual([["Dune", 1]]);
  });

  test("a repeated save doubles nothing, and does not bring a deleted Book back", async () => {
    const rows = [row("Dune"), row("Emma", { copies: 2 })];
    const first = await save(...rows);
    const again = first.map((one) => ({ ...one, result: "already_saved" }));
    expect(await save(...rows)).toEqual(again);
    expect(await all()).toEqual([["Dune", 1], ["Emma", 2]]);
    await catalog.remove(first[0].book_id!);
    expect(await save(...rows)).toEqual([{ ...again[0], book_id: null }, again[1]]);
    expect(await all()).toEqual([["Emma", 2]]);
  });

  test("two saves at the same moment", async () => {
    await Promise.all([save(row("Dune")), save(row("Emma"))]);
    expect(await all()).toEqual([["Dune", 1], ["Emma", 1]]);
  });
});

test("leaving the demo deletes the demo Catalog, signing out does not", async () => {
  await save(row("Dune"));
  await deleteAll("owner:1");
  expect(await all()).toEqual([["Dune", 1]]);
  await deleteAll("demo");
  expect(await all()).toEqual([]);
});
