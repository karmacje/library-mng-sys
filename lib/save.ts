import type { Row } from "@/lib/batch";
import type { SaveResult } from "@/lib/types";

/** Saves the rows, all or none, and gives the result of each receipt. Throws an ApiError (FE-5). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function saveRows(rows: Row[]): Promise<SaveResult[]> {
  throw new Error("Not built yet.");
}
