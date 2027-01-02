import { expect, test } from "vitest";

import { bookKey, bookMatch } from "@/lib/match";

import TEXTS from "./book-match.json";

/** What the SQL function `book_match` gives. `test_titles.py` checks `book-match.json` against the database. */
const SPACES = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
  0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
];
const NOT_SPACES = [0x1c, 0x1f, 0x180e, 0x200b, 0x2060, 0xfeff];

test("same as the database", () => {
  const around = (space: string) => `${space}A${space}${space}b${space}`;
  for (const code of SPACES) expect(bookMatch(around(String.fromCharCode(code))), code.toString(16)).toBe("a b");
  for (const code of NOT_SPACES) {
    const kept = String.fromCharCode(code);
    expect(bookMatch(around(kept)), code.toString(16)).toBe(around(kept).toLowerCase());
  }
  for (const [text, match] of TEXTS) expect(bookMatch(text), text).toBe(match);
  // Not in the file, because PostgreSQL on Windows keeps these two capitals. On Linux, as on Supabase, it does not.
  expect(bookMatch("İSTANBUL ẞ")).toBe("istanbul ß");
});

test("colon", () => {
  const book = { title: "a b", author: "", publisher: "" };
  for (const title of ["a: b", "A :  B", "a:b"]) expect(bookKey({ ...book, title }), title).toBe(bookKey(book));
  expect(bookKey({ ...book, title: "a-b" })).not.toBe(bookKey(book));
  expect(bookKey({ ...book, title: " : " })).toBeNull();
});

test("a book is its title, author and publisher", () => {
  const dune = { title: "Dune", author: "Frank Herbert", publisher: "" };
  expect(bookKey({ title: " DUNE ", author: "frank\u00a0herbert", publisher: " " })).toBe(bookKey(dune));
  // The server composes accents before it compares.
  expect(bookKey({ ...dune, title: "Cafe\u0301" })).toBe(bookKey({ ...dune, title: "Café" }));
  for (const other of [{ title: "Dune!" }, { author: "" }, { publisher: "Ace" }, { title: "Duné" }]) {
    expect(bookKey({ ...dune, ...other })).not.toBe(bookKey(dune));
  }
  expect(bookKey({ title: "a", author: "b", publisher: "" })).not.toBe(bookKey({ title: "a b", author: "", publisher: "" }));
  expect(bookKey({ ...dune, title: " \u3000 " })).toBeNull();
});
