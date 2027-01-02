import type { Job } from "@/lib/batch";
import { ApiError } from "@/lib/errors";
import { classify, extract, type SendOptions } from "@/lib/scan";
import type { ClassifyInput, ClassifyItem, ExtractItem } from "@/lib/types";

type Wait = SendOptions["onWait"];

/** Requests without a clear answer. Asked again with the same ID, the server does not pay for them twice. */
const unanswered = new Map<string, Job>();
const KEEP = ["offline", "timeout", "unreachable", "rate_limited"];

async function ask<Item>(kind: Job["kind"], rowId: string, input: string, send: (job: Job) => Promise<Item[]>) {
  const key = JSON.stringify([kind, rowId, input]);
  const job = unanswered.get(key) ?? { requestId: crypto.randomUUID(), kind, rowIds: [rowId], skipCache: true };
  unanswered.set(key, job);
  try {
    const [item] = await send(job);
    unanswered.delete(key);
    return item;
  } catch (error) {
    if (!(error instanceof ApiError && KEEP.includes(error.code))) unanswered.delete(key);
    throw error;
  }
}

/** The genre of one row, and the Book it equals in the Catalog. For **Re-sort** and **Retake**. */
export const sortBook = (book: ClassifyInput, onWait: Wait): Promise<ClassifyItem> => {
  const { id, title, author, publisher } = book;
  return ask("classify", id, JSON.stringify([title, author, publisher]), (job) => classify(job, [book], { onWait }));
};

/** The text on a new photo. Throws when there is no book to read, so that the row stays as it was. */
export async function readCover(rowId: string, coverId: string, photo: Blob, onWait: Wait): Promise<ExtractItem> {
  const cover = await ask("extract", rowId, coverId, (job) => extract(job, [{ id: rowId, photo }], { onWait }));
  if (cover.status === "non_book") throw new ApiError("invalid_input", "The new photo does not look like a book");
  if (cover.status === "unreadable") throw new ApiError("refused");
  if (cover.status === "error") throw new ApiError(cover.error ?? "invalid_model_reply");
  return cover;
}
