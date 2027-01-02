import { api } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { type ChangedRow, type Fixes, type Issue, toList } from "@/lib/import-check";

/** One list of the file. A tab can hold several. `rows` is the sum of the other five numbers. */
export type ImportBlock = {
  tab: string;
  heading: string;
  /** Null: no sub-genre has the name of this list. */
  subgenre_id: string | null;
  rows: number;
  new: number;
  in_catalog: number;
  /** The same book as an earlier row of the file. */
  repeated: number;
  /** Rows that cannot be imported. */
  problems: number;
  /** Rows that the owner left out. */
  skipped: number;
};
/** `copies` belong to the new Books. `tabs` are those that hold no list. `no_publisher` counts rows. */
export type ImportPreview = {
  blocks: ImportBlock[];
  copies: number;
  tabs: { tab: string; reason: string }[];
  issues: Issue[];
  /** One for each fix that was sent. */
  changed: ChangedRow[];
  no_publisher: number;
};
export type ImportResult = { books: number; copies: number; in_catalog: number };
/** An earlier import. The numbers are what is there now: `books` and `copies` have the scanned Books in them too. */
export type EarlierImport = {
  id: string;
  created_at: string;
  books: number;
  copies: number;
  edited: number;
  scanned: number;
  /** Another file was imported after it. */
  later: boolean;
};
/** `kept`: Books that stay because they were scanned. */
export type Removal = { books: number; copies: number; kept: number };

const MAX_BYTES = 4 * 1024 * 1024; // The backend refuses more.

/** The file as it is now, so that it can be sent again even if it is changed or moved. Throws an ApiError. */
export async function readFile(file: File): Promise<Blob> {
  if (file.size > MAX_BYTES) throw new ApiError("invalid_input", "This file is too large. 4 MB is the most.");
  try {
    return new Blob([await file.arrayBuffer()]);
  } catch {
    throw new ApiError("invalid_input", "This file could not be opened.");
  }
}

/** The body of a check and of an import: the fixes in one line, then the file. */
export function withFixes(file: Blob, fixes: Fixes): Blob {
  const body = new Blob([JSON.stringify({ fixes: toList(fixes) }), "\n", file]);
  if (body.size > MAX_BYTES) {
    throw new ApiError("invalid_input", "The file and your changes are too large together. 4 MB is the most.");
  }
  return body;
}

/** The SHA-256 of the file. Null where the browser has none: on a plain http address, except this computer. */
export async function fingerprint(file: Blob): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What an import would do. Changes nothing. */
export const previewImport = (body: Blob, signal: AbortSignal) =>
  api<ImportPreview>("/api/import/preview", { body, signal });

/** `homes` are the sub-genres, one per block. The same `id` again imports nothing and gives the first answer. */
export function importBooks(body: Blob, id: string, homes: string[]) {
  const query = new URLSearchParams([["import_id", id], ...homes.map((home) => ["subgenre_id", home])]);
  return api<ImportResult>(`/api/import?${query}`, { body });
}

export const earlierImports = async (signal: AbortSignal) =>
  (await api<{ items: EarlierImport[] }>("/api/import", { signal })).items;

/** The same one again removes nothing and gives the first answer. */
export const removeImport = (id: string) =>
  api<Removal>(`/api/import/${encodeURIComponent(id)}`, { method: "DELETE" });

const count = (number: number, one: string, many: string) =>
  `${number.toLocaleString("en")} ${number === 1 ? one : many}`;
const books = (number: number, kind = "") => count(number, `${kind}book`, `${kind}books`);
const copies = (number: number) => count(number, "copy", "copies");

/** A list with refused and left-out rows only needs no genre. */
export const needsGenre = (block: ImportBlock) => block.new + block.in_catalog + block.repeated > 0;

/** One genre for each list, as the API wants it. Null: the owner has to choose it. `any` is for lists without books. */
export const genresToSend = (blocks: ImportBlock[], chosen: (string | null)[], any: string | null) =>
  blocks.map((block, i) => chosen[i] ?? (needsGenre(block) ? null : any));

/** The whole preview in sentences. The first one is the most important. */
export function summary({ blocks, copies: all }: Pick<ImportPreview, "blocks" | "copies">): string[] {
  const sum = (key: "new" | "in_catalog" | "repeated" | "problems" | "skipped") =>
    blocks.reduce((n, block) => n + block[key], 0);
  const [fresh, known, repeated] = [sum("new"), sum("in_catalog"), sum("repeated")];
  const [problems, skipped] = [sum("problems"), sum("skipped")];
  return [
    fresh ? `${books(fresh, "new ")}, with ${copies(all)}.` : "There is no new book in this file.",
    known && `${books(known)} already in the Catalog. Nothing changes there.`,
    repeated &&
      `${count(repeated, "row repeats", "rows repeat")} a book of this file. ${repeated === 1 ? "Its" : "Their"} copies are added up.`,
    problems && `${count(problems, "row", "rows")} cannot be imported.`,
    skipped && `${count(skipped, "row", "rows")} not imported, as you chose.`,
  ].filter((line) => typeof line === "string");
}

/** The numbers of one list. */
export const blockLine = (block: ImportBlock) =>
  [
    `${count(block.rows, "row", "rows")}: ${block.new.toLocaleString("en")} new`,
    block.in_catalog && `${block.in_catalog.toLocaleString("en")} in the Catalog`,
    block.repeated && `${block.repeated.toLocaleString("en")} repeated`,
    block.problems && `${block.problems.toLocaleString("en")} cannot be imported`,
    block.skipped && `${block.skipped.toLocaleString("en")} not imported, as you chose`,
  ]
    .filter(Boolean)
    .join(", ");

export const done = ({ books: added, copies: all, in_catalog: known }: ImportResult) =>
  [
    added ? `${books(added)} imported, with ${copies(all)}.` : "No book was new.",
    known && `${books(known)} already in the Catalog.`,
  ]
    .filter(Boolean)
    .join(" ");

/** "8,655 books with 9,900 copies" */
export const size = ({ books: all, copies: number }: { books: number; copies: number }) =>
  `${books(all)} with ${copies(number)}`;

/** The Books that go when an import is removed. */
export const going = ({ books: all, scanned }: EarlierImport) => all - scanned;

/** What is lost and what stays, before an import is removed. */
export const removalWords = (item: EarlierImport) => {
  const { copies: all, edited, scanned } = item;
  return [
    // How many of the copies belong to the scanned Books is not known here.
    scanned
      ? `${going(item) ? books(going(item)) : "No book"} will be removed from your Catalog.`
      : `${books(going(item))} with ${copies(all)} will be removed from your Catalog.`,
    "Books that were in the Catalog before stay as they are.",
    scanned &&
      `${books(scanned)} scanned since then ` +
        `${scanned === 1 ? "stays as it is, with its photos and all its" : "stay as they are, with their photos and all their"} copies.`,
    edited && `Changes you made to ${books(edited)} since the import are lost.`,
    "You can import the file again afterwards.",
  ].filter((line) => typeof line === "string");
};

export const removed = (result: Removal) =>
  [
    `${books(result.books)} removed, with ${copies(result.copies)}.`,
    result.kept && `${books(result.kept)} scanned since then ${result.kept === 1 ? "stays" : "stay"}.`,
  ]
    .filter(Boolean)
    .join(" ");
