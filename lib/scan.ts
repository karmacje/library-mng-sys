import { api } from "@/lib/api";
import type { Job } from "@/lib/batch";
import { ApiError } from "@/lib/errors";
import type { ClassifyInput, ClassifyItem, CoverInput, ExtractItem, Reply } from "@/lib/types";

/** The ID is the row's ID. */
export type Cover = { id: string; photo: Blob };

export type SendOptions = {
  /** Seconds left while `rate_limited` is waited out, then null. */
  onWait?: (secondsLeft: number | null) => void;
  /** Ends everything at once. The signal's reason is thrown, not an ApiError. */
  signal?: AbortSignal;
  /** Ends only the waiting: a running request still finishes. The `rate_limited` error is thrown. */
  stop?: AbortSignal;
};

const GROUP_COVERS = 6;
/** 4 MB less 64 KB for everything around the photos. */
const GROUP_BYTES = 4_128_768;
/** Seconds. */
const LONGEST_WAIT = 60;
const ALL_WAITING = 180;

/** Covers for one request each, in order. */
export function groups<T extends { photo: Blob }>(covers: T[]): T[][] {
  const result: T[][] = [];
  let bytes = Infinity;
  for (const cover of covers) {
    const size = 4 * Math.ceil(cover.photo.size / 3);
    if (bytes + size > GROUP_BYTES || result.at(-1)?.length === GROUP_COVERS) {
      result.push([]);
      bytes = 0;
    }
    result.at(-1)!.push(cover);
    bytes += size;
  }
  return result;
}

/** Sends one extract job and waits out `rate_limited`. Does not touch the batch. Throws an ApiError. */
export async function extract(job: Job, covers: Cover[], options: SendOptions = {}): Promise<ExtractItem[]> {
  const items = await Promise.all(
    covers.map(async ({ id, photo }): Promise<CoverInput> => ({ id, mime_type: photo.type, data: await base64(photo) })),
  );
  return send("/api/extract", job, items, options);
}

/** Sends one classify job, in the same way. */
export async function classify(job: Job, items: ClassifyInput[], options: SendOptions = {}): Promise<ClassifyItem[]> {
  // Only these fields: the server refuses any other.
  const texts = items.map(({ id, title, author, publisher }) => ({ id, title, author, publisher }));
  return send("/api/classify", job, texts, options);
}

async function send<Item>(path: string, job: Job, items: unknown[], options: SendOptions): Promise<Item[]> {
  const body = { request_id: job.requestId, skip_cache: job.skipCache, items };
  for (let waited = 0; ; ) {
    try {
      return (await api<Reply<Item>>(path, { body, signal: options.signal })).items;
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "rate_limited")) throw error;
      const seconds = Math.max(1, error.retryAfter ?? LONGEST_WAIT);
      waited += seconds;
      if (seconds > LONGEST_WAIT || waited > ALL_WAITING) throw error;
      await wait(seconds, options);
      if (options.stop?.aborted) throw error;
    }
  }
}

async function wait(seconds: number, { onWait, signal, stop }: SendOptions) {
  // By the clock, because a browser slows down timers of a page in the background.
  const until = Date.now() + seconds * 1000;
  let shown = 0;
  try {
    for (let left = seconds; left > 0 && !stop?.aborted; left = Math.ceil((until - Date.now()) / 1000)) {
      if (left !== shown) onWait?.((shown = left));
      await new Promise((resolve) => setTimeout(resolve, 250));
      signal?.throwIfAborted();
    }
  } finally {
    onWait?.(null);
  }
}

async function base64(photo: Blob): Promise<string> {
  const bytes = new Uint8Array(await photo.arrayBuffer());
  let text = "";
  // In parts: a function takes a limited number of arguments.
  for (let at = 0; at < bytes.length; at += 32_768) text += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(text);
}
