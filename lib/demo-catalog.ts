import type { Row } from "@/lib/batch";
import { notStored } from "@/lib/batch-store";
import type { CatalogSource } from "@/lib/catalog-source";
import { database, type DemoBooks } from "@/lib/drafts";
import { ApiError } from "@/lib/errors";
import { bookKey, bookMatch, lower } from "@/lib/match";
import type { Book, BookText, ClassifyInput, ClassifyItem, Genre, SaveDuplicate, SaveResult } from "@/lib/types";

/**
 * The demo Catalog: one record in the `demo_books` store of this browser. The same rules as the SQL functions
 * `save_books`, `list_books`, `edit_book` and `delete_book`. Keep them in step.
 */

const ID = "catalog";
const PAGE = 24;
const MAX_COPIES = 1_000_000;

async function read(): Promise<Book[]> {
  const store = await database().then(
    (db) => db.get("demo_books", ID),
    (error) => Promise.reject(notStored(error)),
  );
  return store?.books ?? [];
}

/** `work` changes what is stored, in one transaction. If it throws, or the storage is full, nothing changes. */
async function change<T>(work: (now: DemoBooks) => T): Promise<T> {
  try {
    const tx = (await database()).transaction("demo_books", "readwrite");
    const now = (await tx.store.get(ID)) ?? { id: ID, books: [], receipts: {} };
    const result = work(now);
    await Promise.all([tx.store.put(now), tx.done]);
    return result;
  } catch (error) {
    throw error instanceof ApiError ? error : notStored(error);
  }
}

// ---- What the server does with its input ----

const clean = (text: string) => text.normalize("NFC").trim();

const sameBook = (books: Book[], text: BookText) => {
  const key = bookKey(text);
  return books.find((book) => key !== null && bookKey(book) === key);
};

function placeOf(subgenreId: string | null, genres: Genre[]) {
  for (const { id, name, subgenres } of genres) {
    const subgenre = subgenres.find((one) => one.id === subgenreId);
    if (subgenre) return { genre_id: id, genre: name, subgenre_id: subgenre.id, subgenre: subgenre.name };
  }
  return null;
}

/**
 * With the names of now. A genre that the owner deleted since then keeps the name it had.
 * The demo keeps no photos, and Books from before there were any do not say so.
 */
const named = (book: Book, genres: Genre[]): Book => ({ ...book, ...placeOf(book.subgenre_id, genres), photos: [] });

const conflict = (items: unknown[]) => new ApiError("duplicate", "", undefined, null, items, 409);
const refused = (code: "not_found" | "invalid_input", status: number) =>
  new ApiError(code, "", undefined, null, null, status);

// ---- Scan and save ----

/** The demo version of `find_books`: the answer of the AI, with the Books that are in the demo Catalog already. */
export async function withDemoBooks(asked: ClassifyInput[], sorted: ClassifyItem[]): Promise<ClassifyItem[]> {
  // The AI was asked and counted, so its answer must not be lost. The save looks again.
  const books = await read().catch(() => []);
  return sorted.map((item) => {
    const text = asked.find(({ id }) => id === item.id);
    const book = text && sameBook(books, text);
    if (!book) return item;
    const { genre_id, subgenre_id } = book;
    return { id: item.id, status: "ready", genre_id, subgenre_id, confidence: 1, duplicate: { type: "catalog", book } };
  });
}

/** `saveRows` of the demo. */
export const saveDemoRows = (rows: Row[], genres: Genre[]): Promise<SaveResult[]> =>
  change(({ books, receipts }) => {
    const undecided: SaveDuplicate[] = [];
    const results = rows.map(({ receipt, copies, subgenreId, action, ...row }): SaveResult => {
      if (receipt in receipts) return { receipt, result: "already_saved", book_id: receipts[receipt] };
      const text = { title: clean(row.title), author: clean(row.author), publisher: clean(row.publisher) };
      checkValues(text.title, copies);
      let book = sameBook(books, text);
      const result = book ? "copies_added" : "created";
      if (!book) {
        const place = placeOf(subgenreId, genres);
        if (!place) throw refused("not_found", 404);
        book = { id: crypto.randomUUID(), ...text, copies, ...place, photos: [] };
        books.push(book);
      } else if (action === "add_copy") book.copies += copies;
      else undecided.push({ receipt, book });
      receipts[receipt] = book.id;
      return { receipt, result, book_id: book.id };
    });
    if (undecided.length) throw conflict(undecided);
    return results;
  });

function checkValues(title: string, copies: number | undefined) {
  const wrong = copies !== undefined && (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES);
  if (!bookMatch(title) || wrong) throw refused("invalid_input", 422);
}

// ---- The Catalog screen ----

/** The order of the database, as far as a browser has it. */
const { compare } = new Intl.Collator("en");

/** No `exportCsv`: the demo has no export. */
export const demoCatalog = (genres: Genre[]): CatalogSource => ({
  async list({ q = "", genre_id, subgenre_id, sort, page = 1 }) {
    const wanted = lower(clean(q));
    const found = (await read())
      .map((book) => named(book, genres))
      .filter((book) => !genre_id || book.genre_id === genre_id)
      .filter((book) => !subgenre_id || book.subgenre_id === subgenre_id)
      .filter(({ title, author, publisher }) => lower(`${title} ${author} ${publisher}`).includes(wanted))
      .sort(
        (a, b) =>
          (sort === "copies" ? b.copies - a.copies : 0) ||
          compare(lower(a.title), lower(b.title)) ||
          (a.id < b.id ? -1 : 1),
      );
    const pages = Math.max(1, Math.ceil(found.length / PAGE));
    const shown = Math.min(Math.max(1, page), pages);
    const copies = found.reduce((sum, book) => sum + book.copies, 0);
    return { items: found.slice((shown - 1) * PAGE, shown * PAGE), total: found.length, copies, page: shown, pages };
  },

  edit: (id, changes) =>
    change(({ books }) => {
      const at = books.findIndex((book) => book.id === id);
      if (at < 0) throw refused("not_found", 404);
      const book = named({ ...books[at], ...changes }, genres);
      for (const field of ["title", "author", "publisher"] as const) book[field] = clean(book[field]);
      checkValues(book.title, changes.copies);
      const twin = sameBook(books.toSpliced(at, 1), book);
      if (twin) throw conflict([{ book: named(twin, genres) }]);
      if (changes.subgenre_id && !placeOf(changes.subgenre_id, genres)) throw refused("not_found", 404);
      return (books[at] = book);
    }),

  remove: (id) =>
    change(({ books, receipts }) => {
      const at = books.findIndex((book) => book.id === id);
      if (at < 0) throw refused("not_found", 404);
      books.splice(at, 1);
      // Receipts stay, so that a repeated save does not bring the Book back.
      for (const receipt in receipts) if (receipts[receipt] === id) receipts[receipt] = null;
    }),
});
