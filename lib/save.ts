import { api } from "@/lib/api";
import type { Row } from "@/lib/batch";
import { ApiError } from "@/lib/errors";
import type { SaveItem, SaveResult } from "@/lib/types";

const toItem = (row: Row, photo: boolean): SaveItem => ({
  receipt: row.receipt,
  title: row.title,
  author: row.author,
  publisher: row.publisher,
  subgenre_id: row.subgenreId!, // A row without one blocks the save.
  copies: row.copies,
  duplicate_action: row.action === "add_copy" ? "add_copy" : null,
  photo,
});

/**
 * Saves the rows, all or none, and gives the result of each receipt. Throws an ApiError.
 * `photos`: the receipts whose photo was uploaded.
 */
export async function saveRows(rows: Row[], photos: string[]): Promise<SaveResult[]> {
  const body = { request_id: crypto.randomUUID(), items: rows.map((row) => toItem(row, photos.includes(row.receipt))) };
  return (await api<{ items: SaveResult[] }>("/api/books/save", { body })).items;
}

/** Only the library itself gives these. It looks at the receipts first, so an earlier try did not work either. */
const SETTLED = ["duplicate", "not_found", "invalid_input", "batch_full", "too_large"];

/**
 * After this error the rows may have been saved. `before`: an earlier try ended like that, and then a refusal
 * that comes before the library is asked, such as being signed out, says nothing about that try.
 */
export function isUnclear(error: unknown, before: boolean): boolean {
  if (!(error instanceof ApiError)) return true;
  if (["offline", "timeout", "unreachable"].includes(error.code)) return true;
  if (error.status !== null && error.status >= 500) return true;
  return before && !SETTLED.includes(error.code);
}
