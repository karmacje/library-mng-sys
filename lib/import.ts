import { api } from "@/lib/api";
import { ApiError } from "@/lib/errors";

/** One list of the file. A tab can hold several. `rows` is the sum of the other four numbers. */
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
  problems: number;
};
/** A row that cannot be imported. `heading` and `row` are null when it is about the whole tab. */
export type ImportProblem = { tab: string; heading: string | null; row: number | null; reason: string };
/** `copies` belong to the new Books. Of the problems only the first 200 are listed. */
export type ImportPreview = { blocks: ImportBlock[]; copies: number; problems: ImportProblem[] };
export type ImportResult = { books: number; copies: number; in_catalog: number };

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

/** What an import would do. Changes nothing. */
export const previewImport = (file: Blob, signal: AbortSignal) =>
  api<ImportPreview>("/api/import/preview", { body: file, signal });

/** `homes` are the sub-genres, one per block. The same `id` again imports nothing and gives the first answer. */
export function importBooks(file: Blob, id: string, homes: string[]) {
  const query = new URLSearchParams([["import_id", id], ...homes.map((home) => ["subgenre_id", home])]);
  return api<ImportResult>(`/api/import?${query}`, { body: file });
}

const count = (number: number, one: string, many: string) =>
  `${number.toLocaleString("en")} ${number === 1 ? one : many}`;
const books = (number: number, kind = "") => count(number, `${kind}book`, `${kind}books`);
const copies = (number: number) => count(number, "copy", "copies");

/** The whole preview in sentences. The first one is the most important. */
export function summary({ blocks, copies: all }: ImportPreview): string[] {
  const sum = (key: "new" | "in_catalog" | "repeated" | "problems") => blocks.reduce((n, block) => n + block[key], 0);
  const [fresh, known, repeated, problems] = [sum("new"), sum("in_catalog"), sum("repeated"), sum("problems")];
  return [
    fresh ? `${books(fresh, "new ")}, with ${copies(all)}.` : "There is no new book in this file.",
    known && `${books(known)} already in the Catalog. Nothing changes there.`,
    repeated &&
      `${count(repeated, "row repeats", "rows repeat")} a book of this file. ${repeated === 1 ? "Its" : "Their"} copies are added up.`,
    problems && `${count(problems, "row", "rows")} cannot be imported.`,
  ].filter((line) => typeof line === "string");
}

/** The numbers of one list. */
export const blockLine = (block: ImportBlock) =>
  [
    `${count(block.rows, "row", "rows")}: ${block.new.toLocaleString("en")} new`,
    block.in_catalog && `${block.in_catalog.toLocaleString("en")} in the Catalog`,
    block.repeated && `${block.repeated.toLocaleString("en")} repeated`,
    block.problems && `${block.problems.toLocaleString("en")} cannot be imported`,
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
