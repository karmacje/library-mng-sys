import { expect, test } from "vitest";

import { type Batch, newBatch, newRow, reduce, type Row } from "@/lib/batch";
import { blockers, duplicates, needsCheck, notes, type ReviewAction, savedWords } from "@/lib/batch-review";
import { ApiError } from "@/lib/errors";
import { isUnclear } from "@/lib/save";
import type { Book, ClassifyItem, ExtractItem, SaveResult } from "@/lib/types";

const book = (values: Partial<Book> = {}) => ({ id: "book", copies: 2, subgenre_id: "manga", ...values }) as Book;
const row = (values: Partial<Row> = {}) =>
  newRow({ read: "ok", title: "Dune", author: "Herbert", subgenreId: "fantasy", sorted: true, ...values });
const batch = (rows: Row[], values: Partial<Batch> = {}): Batch => ({ ...newBatch(), phase: "review", rows, ...values });
const run = (before: Batch, ...actions: ReviewAction[]) =>
  actions.reduce((state, action) => reduce(state, action), { current: before, next: null as Batch | null }).current;
const twins = (rows: Row[]) => rows.map(({ id }) => duplicates(rows).get(id));

const sorted = (values: Partial<ClassifyItem> = {}): ClassifyItem => ({
  id: "x",
  status: "ready",
  genre_id: "fiction",
  subgenre_id: "manga",
  confidence: 0.9,
  duplicate: null,
  ...values,
});
const cover = (values: Partial<ExtractItem> = {}): ExtractItem => ({
  id: "x",
  status: "ready",
  title: "Emma",
  author: "Austen",
  publisher: "",
  confidence: 0.9,
  field_confidence: { title: 0.9, author: 0.9, publisher: 0 },
  ...values,
});

test("duplicates", () => {
  const rows = [row(), row({ title: " DUNE " }), row({ title: "dune", author: "HERBERT" }), row({ title: "Emma" })];
  const [a, b, c] = rows;
  expect(twins(rows)).toEqual([undefined, { row: 1 }, { row: 1 }, undefined]);

  // Blank titles never match.
  expect(twins([row({ title: " " }), row({ title: "" })])).toEqual([undefined, undefined]);
  // A match in the Catalog wins, and the rows after it still see this one.
  const match = book();
  expect(twins([row({ match }), b])).toEqual([{ book: match }, { row: 1 }]);

  // Decisions follow.
  const decided = run(
    batch(rows),
    { type: "review/decide", id: b.id, action: "add_copy" },
    { type: "review/decide", id: c.id, action: "skip" },
  );
  expect(decided.rows.map((one) => one.action)).toEqual([null, "add_copy", "skip", null]);

  // Without the first, the second is the first. The third is still a duplicate.
  const removed = run(decided, { type: "review/remove", id: a.id });
  expect(twins(removed.rows)).toEqual([undefined, { row: 1 }, undefined]);
  expect(removed.rows.map((one) => one.action)).toEqual([null, "skip", null]);
  const back = run(removed, { type: "review/restore", row: a, index: 0 });
  expect(twins(back.rows)).toEqual([undefined, { row: 1 }, { row: 1 }, undefined]);
  expect(back.rows.map((one) => one.action)).toEqual([null, null, "skip", null]);

  // The first becomes another book, and back.
  const edited = run(decided, { type: "review/edit", id: a.id, changes: { title: "Dune 2" } });
  expect(twins(edited.rows)).toEqual([undefined, undefined, { row: 2 }, undefined]);
  expect(edited.rows.map((one) => one.action)).toEqual([null, null, "skip", null]);
  // A row becomes one by an edit.
  const fourth = run(edited, { type: "review/edit", id: rows[3].id, changes: { title: "Dune 2" } });
  expect(twins(fourth.rows)[3]).toEqual({ row: 1 });
});

test("a decision is only taken for a duplicate", () => {
  const [a, b] = [row(), row({ title: "Emma" })];
  const before = batch([a, b]);
  expect(run(before, { type: "review/decide", id: b.id, action: "skip" }).rows[1].action).toBeNull();
  const matched = batch([row({ match: book(), action: "add_copy" })]);
  const after = run(matched, { type: "review/edit", id: matched.rows[0].id, changes: { publisher: "Ace" } });
  expect(after.rows[0]).toMatchObject({ match: null, action: null, subgenreId: "fantasy" });
});

test("what blocks a save", () => {
  const good = row({ title: "Good" });
  expect(blockers([good])).toEqual({ reasons: [], first: undefined });
  const match = book();
  const cases: [Partial<Row>, string][] = [
    [{ read: "waiting", title: "", subgenreId: null }, "Row 2 has not been read yet."],
    [{ title: " \u3000" }, "Row 2 has no title."],
    [{ subgenreId: null }, "Row 2 has no sub-genre."],
    [{ copies: 0 }, "Row 2 has no valid number of copies."],
    [{ copies: 1.5 }, "Row 2 has no valid number of copies."],
    [{ copies: 1_000_001 }, "Row 2 has no valid number of copies."],
    [{ match }, "Row 2 is a duplicate: choose Add copy or Skip."],
    [{ title: "GOOD" }, "Row 2 is a duplicate: choose Add copy or Skip."],
  ];
  for (const [values, reason] of cases) {
    const bad = row(values);
    expect(blockers([good, bad])).toEqual({ reasons: [reason], first: bad });
  }

  // Every reason is named, with every row, and the first one on the screen is the first.
  const rows = [good, row({ copies: 0 }), ...Array.from({ length: 3 }, (_, n) => row({ title: "", author: `${n}` }))];
  expect(blockers(rows)).toEqual({
    reasons: ["Rows 3, 4 and 5 have no title.", "Row 2 has no valid number of copies."],
    first: rows[1],
  });

  // A skipped row stops nothing. A decided duplicate with every field is fine, and so is a doubtful one.
  const skipped = row({ match, action: "skip", title: "", subgenreId: null, copies: 0, read: "waiting" });
  expect(blockers([good, skipped, row({ match, action: "add_copy" }), row({ title: "Emma", check: ["title"] })]).reasons).toEqual([]);
});

test("highlights in words", () => {
  const words = (values: Partial<Row>) => Object.fromEntries(Object.entries(notes(row(values))).filter(([, text]) => text));
  expect(words({})).toEqual({});
  expect(words({ check: ["title", "author", "publisher", "genre"] })).toEqual({
    title: "Check the title",
    author: "Check the author",
    publisher: "Check the publisher",
    genre: "Check the genre",
  });
  expect(words({ subgenreId: null, check: ["genre"] })).toEqual({ genre: "Choose a genre" });
  expect(words({ read: "unreadable", title: "", check: ["title"] })).toEqual({
    row: "This cover could not be read. Retake it or type it in.",
    title: "Type the title",
  });
  expect(words({ read: "non_book" })).toEqual({ row: "This does not look like a book." });
  expect(words({ read: "error", error: "refused" }).row).toContain("This cover could not be read.");
  expect(words({ read: "waiting", title: "", subgenreId: null })).toEqual({ row: "This cover has not been read yet." });
  expect(needsCheck(row({ check: ["genre"] }))).toBe(true);
  expect(needsCheck(row({ check: ["genre"], match: book(), action: "skip" }))).toBe(false);
});

test("an edit", () => {
  const before = row({ read: "unreadable", title: "", check: ["title", "author"], receipt: "r" });
  const after = run(batch([before]), { type: "review/edit", id: before.id, changes: { title: "Emma" } }).rows[0];
  expect(after).toEqual({ ...before, title: "Emma", read: "ok", error: undefined, check: ["author"] });

  const same = batch([before]);
  expect(run(same, { type: "review/edit", id: before.id, changes: { title: "" } })).toBe(same);
  expect(run(same, { type: "review/edit", id: "gone", changes: { title: "x" } })).toBe(same);
});

test("the genre", () => {
  const one = row({ check: ["genre"], sorted: false });
  const cleared = run(batch([one]), { type: "review/genre", id: one.id, subgenreId: null }).rows[0];
  expect(cleared).toMatchObject({ subgenreId: null, sorted: false, check: [] });
  const chosen = run(batch([cleared]), { type: "review/genre", id: one.id, subgenreId: "manga" }).rows[0];
  expect(chosen).toMatchObject({ subgenreId: "manga", sorted: true });
  // The Book in the Catalog decides.
  const matched = batch([row({ match: book(), subgenreId: "manga" })]);
  expect(run(matched, { type: "review/genre", id: matched.rows[0].id, subgenreId: "fantasy" })).toBe(matched);
});

test("an unfinished job is dropped when one of its rows changes", () => {
  const [a, b] = [row(), row({ title: "Emma" })];
  const job = { requestId: "1", kind: "classify" as const, rowIds: [a.id], skipCache: false };
  const before = batch([a, b], { job });
  expect(run(before, { type: "review/edit", id: b.id, changes: { title: "x" } }).job).toBe(job);
  expect(run(before, { type: "review/copies", id: a.id, copies: 3 }).job).toBe(job);
  expect(run(before, { type: "review/edit", id: a.id, changes: { title: "x" } }).job).toBeNull();
  expect(run(before, { type: "review/genre", id: a.id, subgenreId: "manga" }).job).toBeNull();
  expect(run(before, { type: "review/remove", id: a.id }).job).toBeNull();
});

test("re-sort", () => {
  const one = row({ check: ["title", "genre"] });
  const sort = (result: ClassifyItem) => run(batch([one]), { type: "review/sorted", row: one, result }).rows[0];
  expect(sort(sorted())).toEqual({ ...one, subgenreId: "manga", check: ["title"] });
  expect(sort(sorted({ status: "needs_attention" })).check).toEqual(["title", "genre"]);
  const match = book({ subgenre_id: "comics" });
  expect(sort(sorted({ duplicate: { type: "catalog", book: match } }))).toMatchObject({ match, subgenreId: "comics" });
  expect(sort(sorted({ duplicate: { type: "batch", of: "y" } }))).toMatchObject({ match: null, subgenreId: "manga" });
});

test("retake", () => {
  const before = row({ copies: 3, match: book(), action: "skip", check: ["author"], read: "error", error: "refused" });
  const take = (item: ExtractItem, result: ClassifyItem | null) =>
    run(batch([row({ title: "x" }), before]), { type: "review/retaken", row: before, coverId: "new", cover: item, result })
      .rows[1];
  expect(take(cover(), sorted())).toEqual({
    ...before,
    ...{ coverId: "new", title: "Emma", author: "Austen", publisher: "", subgenreId: "manga", sorted: true },
    ...{ match: null, action: null, check: [], read: "ok", error: undefined },
  });
  const doubtful = (values: Partial<ExtractItem>) => take(cover({ status: "needs_attention", ...values }), null).check;
  expect(doubtful({ field_confidence: { title: 0.9, author: 0.5, publisher: 0 } })).toEqual(["author"]);
  expect(doubtful({ title: "" })).toEqual(["title"]);
  expect(doubtful({ confidence: 0.5 })).toEqual(["title"]);
  const failed = sorted({ status: "error", genre_id: null, subgenre_id: null });
  expect(take(cover(), failed)).toMatchObject({ subgenreId: null, sorted: true, check: ["genre"] });
});

test("a late answer changes only the row it was made for", () => {
  const one = row();
  const late: ReviewAction[] = [
    { type: "review/sorted", row: one, result: sorted() },
    { type: "review/retaken", row: one, coverId: "new", cover: cover(), result: null },
  ];
  const others = [
    batch([]),
    run(batch([one]), { type: "review/edit", id: one.id, changes: { title: "x" } }),
    batch([one], { phase: "saving" }),
    batch([one], { phase: "scanning" }),
  ];
  for (const action of late) for (const before of others) expect(run(before, action)).toBe(before);
});

test("during a save nothing changes", () => {
  const [a, b] = [row({ match: book(), action: "add_copy" }), row()];
  const before = run(batch([a, b]), { type: "review/saving" });
  expect(before.phase).toBe("saving");
  for (const action of [
    { type: "review/edit", id: a.id, changes: { title: "x" } },
    { type: "review/copies", id: a.id, copies: 9 },
    { type: "review/genre", id: b.id, subgenreId: "manga" },
    { type: "review/decide", id: a.id, action: "skip" },
    { type: "review/remove", id: a.id },
    { type: "review/restore", row: row(), index: 0 },
    { type: "review/saving" },
  ] satisfies ReviewAction[]) {
    expect(run(before, action)).toBe(before);
  }
  expect(run(before, { type: "review/reopen" })).toEqual({ ...before, phase: "review" });
  const found = book({ subgenre_id: "comics" });
  const refused = run(before, { type: "review/duplicates", items: [{ receipt: b.receipt, book: found }] });
  expect(refused).toMatchObject({ phase: "review", rows: [a, { match: found, subgenreId: "comics", action: null }] });
});

test("which errors leave a save unclear", () => {
  const error = (code: string, status: number | null = null) => new ApiError(code, "", undefined, null, null, status);
  const always = [error("offline"), error("timeout", 504), error("unreachable", 404), error("database_unavailable", 503)];
  for (const one of [...always, new TypeError("not a reply")]) expect(isUnclear(one, false)).toBe(true);
  for (const one of [error("unauthenticated"), error("unauthenticated", 403), error("rate_limited", 429)]) {
    expect(isUnclear(one, false)).toBe(false);
    expect(isUnclear(one, true)).toBe(true); // Says nothing about the try before it.
  }
  for (const one of [error("duplicate", 409), error("not_found", 404), error("invalid_input", 422)]) {
    expect(isUnclear(one, true)).toBe(false);
  }
});

test("what was saved, in words", () => {
  const words = (...results: [SaveResult["result"], copies: number][]) => {
    const rows = results.map(([, copies]) => row({ copies }));
    return savedWords(rows, rows.map(({ receipt }, n) => ({ receipt, result: results[n][0], book_id: null })));
  };
  expect(words(["created", 4], ["created", 1], ["copies_added", 3])).toBe("2 books added, 3 copies added.");
  expect(words(["created", 1])).toBe("1 book added.");
  expect(words(["copies_added", 1], ["already_saved", 1], ["already_saved", 5])).toBe("1 copy added. 2 were saved earlier.");
  expect(words(["already_saved", 1], ["already_saved", 1])).toBe("2 books were saved earlier.");
  expect(words(["already_saved", 1])).toBe("1 book was saved earlier.");
});
