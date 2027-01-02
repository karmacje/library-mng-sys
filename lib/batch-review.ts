import type { Action, Batch, Field, Row, State } from "@/lib/batch";
import { ApiError, explain } from "@/lib/errors";
import { bookKey, bookMatch } from "@/lib/match";
import type { Book, BookText, ClassifyItem, ExtractItem, SaveDuplicate, SaveResult } from "@/lib/types";

/** The rules of the review table. Pure: no browser calls. */

const TEXTS = ["title", "author", "publisher"] as const;
const LOW_CONFIDENCE = 0.75;
export const MAX_COPIES = 1_000_000;

/** What the review table does to the batch. */
export type ReviewAction =
  | { type: "review/edit"; id: string; changes: Partial<BookText> }
  /** 0 stands for anything that is not a number of copies. */
  | { type: "review/copies"; id: string; copies: number }
  /** Null: another genre was chosen, and no sub-genre yet. */
  | { type: "review/genre"; id: string; subgenreId: string | null }
  | { type: "review/decide"; id: string; action: "add_copy" | "skip" }
  | { type: "review/remove"; id: string }
  /** **Undo** of a removal. */
  | { type: "review/restore"; row: Row; index: number }
  /** Results of the AI. `row` is the one they were asked for: if it is another by now, nothing happens. */
  | { type: "review/sorted"; row: Row; result: ClassifyItem }
  | { type: "review/retaken"; row: Row; coverId: string; cover: ExtractItem; result: ClassifyItem | null }
  /** The rows are locked until the answer to a save is clear. */
  | { type: "review/saving" }
  /** Nothing was saved. */
  | { type: "review/reopen" }
  /** Nothing was saved, because of these Books. */
  | { type: "review/duplicates"; items: SaveDuplicate[] };

export function review(state: State, action: Action): State {
  const current = withoutOldDecisions(change(state.current, action));
  return current === state.current ? state : { ...state, current };
}

function change(batch: Batch, action: Action): Batch {
  if (batch.phase === "saving") {
    if (action.type === "review/reopen") return { ...batch, phase: "review" };
    if (action.type !== "review/duplicates") return batch;
    const books = new Map(action.items.map((item) => [item.receipt, item.book]));
    const rows = batch.rows.map((row) => {
      const book = books.get(row.receipt);
      return book ? { ...matched(row, book), action: null } : row;
    });
    return { ...batch, phase: "review", rows };
  }
  if (batch.phase !== "review") return batch;
  switch (action.type) {
    case "review/edit":
      return withRow(batch, action.id, (row) => edit(row, action.changes));
    case "review/copies":
      return withRow(batch, action.id, (row) => ({ ...row, copies: action.copies }), false);
    case "review/genre":
      return withRow(batch, action.id, (row) => {
        if (row.match) return row; // It has the genre of that Book.
        const { subgenreId } = action;
        return { ...row, subgenreId, sorted: row.sorted || !!subgenreId, check: without(row.check, "genre") };
      });
    case "review/decide":
      return withRow(batch, action.id, (row) => ({ ...row, action: action.action }), false);
    case "review/remove": {
      const rows = batch.rows.filter((row) => row.id !== action.id);
      return rows.length === batch.rows.length ? batch : { ...batch, rows, job: jobWithout(batch, action.id) };
    }
    case "review/restore":
      if (batch.rows.some((row) => row.id === action.row.id)) return batch;
      return { ...batch, rows: batch.rows.toSpliced(action.index, 0, action.row) };
    case "review/sorted":
      return withRow(batch, action.row.id, (row) => (row === action.row ? sort(row, action.result) : row));
    case "review/retaken":
      return withRow(batch, action.row.id, (row) => (row === action.row ? retake(row, action) : row));
    case "review/saving":
      return { ...batch, phase: "saving" };
    default:
      return batch;
  }
}

/** `inJob`: an unfinished job with this row would ask for its old self, and is dropped. */
function withRow(batch: Batch, id: string, update: (row: Row) => Row, inJob = true): Batch {
  const at = batch.rows.findIndex((row) => row.id === id);
  if (at < 0) return batch;
  const row = update(batch.rows[at]);
  if (row === batch.rows[at]) return batch;
  return { ...batch, rows: batch.rows.with(at, row), job: inJob ? jobWithout(batch, id) : batch.job };
}

const jobWithout = ({ job }: Batch, id: string) => (job?.rowIds.includes(id) ? null : job);
const without = (check: Field[], field: Field) => check.filter((one) => one !== field);

/** A book of the Catalog keeps the genre it has there. */
const matched = (row: Row, book: Book): Row => ({
  ...row,
  match: book,
  subgenreId: book.subgenre_id,
  sorted: true,
  check: without(row.check, "genre"),
});

/** Another text is another book, so the match and the decision go. What was typed in counts as read. */
function edit(row: Row, changes: Partial<BookText>): Row {
  const changed = TEXTS.filter((field) => changes[field] !== undefined && changes[field] !== row[field]);
  if (!changed.length) return row;
  const check = row.check.filter((field) => !(changed as Field[]).includes(field));
  return { ...row, ...changes, check, read: "ok", error: undefined, match: null, action: null };
}

function sort(row: Row, { status, subgenre_id, duplicate }: ClassifyItem): Row {
  if (duplicate?.type === "catalog") return matched(row, duplicate.book);
  const check = without(row.check, "genre");
  if (status !== "ready") check.push("genre");
  return { ...row, match: null, subgenreId: subgenre_id, sorted: true, check };
}

/** A new photo: the text, the genre and the decision go. The receipt, the place and the copies stay. */
function retake(
  row: Row,
  { coverId, cover, result }: { coverId: string; cover: ExtractItem; result: ClassifyItem | null },
): Row {
  const { title, author, publisher } = cover;
  const check: Field[] = TEXTS.filter((field) => cover[field] && cover.field_confidence[field] < LOW_CONFIDENCE);
  if (!title) check.unshift("title");
  if (!check.length && cover.status !== "ready") check.push("title");
  const empty = { match: null, action: null, subgenreId: null, sorted: false };
  const read: Row = { ...row, ...empty, coverId, title, author, publisher, check, read: "ok", error: undefined };
  return result ? sort(read, result) : read;
}

/** Only a duplicate has a decision. Looked at after every change, because another row can make the difference. */
function withoutOldDecisions(batch: Batch): Batch {
  if (batch.phase === "saving" || !batch.rows.some((row) => row.action)) return batch;
  const found = duplicates(batch.rows);
  if (batch.rows.every((row) => !row.action || found.has(row.id))) return batch;
  return { ...batch, rows: batch.rows.map((row) => (found.has(row.id) ? row : { ...row, action: null })) };
}

// ---- What the rows mean ----

/** The Book it equals, or the number of the first such row of this batch. */
export type Twin = { book: Book } | { row: number };

/** The duplicates by row ID. Worked out each time, so that edits and removals are always right. */
export function duplicates(rows: Row[]): Map<string, Twin> {
  const found = new Map<string, Twin>();
  const first = new Map<string, number>();
  rows.forEach((row, at) => {
    const key = bookKey(row);
    const earlier = key === null ? undefined : first.get(key);
    if (row.match) found.set(row.id, { book: row.match });
    else if (earlier !== undefined) found.set(row.id, { row: earlier + 1 });
    if (key !== null && earlier === undefined) first.set(key, at);
  });
  return found;
}

const isBlank = (text: string) => !bookMatch(text);
const wrongCopies = ({ copies }: Row) => !Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES;

export type Notes = { row?: string; copies?: string } & Partial<Record<Field, string>>;

/** What to look at in a row, in words, by field. Empty when nothing is doubtful. */
export function notes(row: Row): Notes {
  const copies = wrongCopies(row) ? "Use a whole number from 1 to 1,000,000" : undefined;
  if (row.read === "waiting") return { row: "This cover has not been read yet.", copies };
  const found: Notes = { copies };
  for (const field of TEXTS) if (row.check.includes(field)) found[field] = `Check the ${field}`;
  if (isBlank(row.title)) found.title = "Type the title";
  if (!row.subgenreId) found.genre = "Choose a genre";
  else if (row.check.includes("genre")) found.genre = "Check the genre";
  if (row.read === "unreadable") found.row = "This cover could not be read. Retake it or type it in.";
  if (row.read === "non_book") found.row = "This does not look like a book.";
  if (row.read === "error") found.row = explain(new ApiError(row.error ?? "invalid_model_reply"));
  return found;
}

/** A skipped row is not saved, so there is nothing to check. */
export const needsCheck = (row: Row) => row.action !== "skip" && Object.values(notes(row)).some(Boolean);

/** Everything but **Skip**. */
export const toSave = (rows: Row[]) => rows.filter((row) => row.action !== "skip");

/** What stops a save, in words, and the first such row. */
export function blockers(rows: Row[]): { reasons: string[]; first: Row | undefined } {
  const twins = duplicates(rows);
  const open = (row: Row) => row.action !== "skip";
  const read = (row: Row) => open(row) && row.read !== "waiting";
  const checks: [(row: Row) => boolean, one: string, more: string][] = [
    [(row) => open(row) && !read(row), "has not been read yet", "have not been read yet"],
    [(row) => read(row) && isBlank(row.title), "has no title", "have no title"],
    [(row) => read(row) && !row.subgenreId, "has no sub-genre", "have no sub-genre"],
    [(row) => open(row) && wrongCopies(row), "has no valid number of copies", "have no valid number of copies"],
    [
      (row) => twins.has(row.id) && !row.action,
      "is a duplicate: choose Add copy or Skip",
      "are duplicates: choose Add copy or Skip",
    ],
  ];
  const reasons = checks.flatMap(([blocks, one, more]) => {
    const found = rows.flatMap((row, at) => (blocks(row) ? [at + 1] : []));
    if (!found.length) return [];
    return [found.length === 1 ? `Row ${found[0]} ${one}.` : `Rows ${list(found)} ${more}.`];
  });
  return { reasons, first: rows.find((row) => checks.some(([blocks]) => blocks(row))) };
}

const list = (numbers: number[]) => `${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;

export const count = (number: number, one: string, more = `${one}s`) =>
  `${number.toLocaleString("en-US")} ${number === 1 ? one : more}`;

/** "12 books added, 3 copies added. 2 were saved earlier." */
export function savedWords(rows: Row[], results: SaveResult[]): string {
  const copies = new Map(rows.map((row) => [row.receipt, row.copies]));
  const of = (result: SaveResult["result"]) => results.filter((one) => one.result === result);
  const created = of("created").length;
  const added = of("copies_added").reduce((sum, { receipt }) => sum + (copies.get(receipt) ?? 0), 0);
  const earlier = of("already_saved").length;
  const now = [created && `${count(created, "book")} added`, added && `${count(added, "copy", "copies")} added`];
  const words = now.filter(Boolean).join(", ");
  if (!words) return `${count(earlier, "book was", "books were")} saved earlier.`;
  return `${words}.${earlier ? ` ${count(earlier, "was", "were")} saved earlier.` : ""}`;
}
