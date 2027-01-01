import type { Job } from "@/lib/batch";
import type { ClassifyInput, ClassifyItem, ExtractItem } from "@/lib/types";

/** The ID is the row's ID. */
export type Cover = { id: string; photo: Blob };

export type SendOptions = {
  /** Seconds left while `rate_limited` is waited out, then null. */
  onWait?: (secondsLeft: number | null) => void;
  signal?: AbortSignal;
};

/** Sends one extract job and waits out `rate_limited`. Does not touch the batch. Throws an ApiError (FE-4). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function extract(job: Job, covers: Cover[], options: SendOptions = {}): Promise<ExtractItem[]> {
  throw new Error("Not built yet.");
}

/** Sends one classify job, in the same way (FE-4). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function classify(job: Job, items: ClassifyInput[], options: SendOptions = {}): Promise<ClassifyItem[]> {
  throw new Error("Not built yet.");
}
