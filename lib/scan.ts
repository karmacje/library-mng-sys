import { api } from "@/lib/api";
import type { Action, Batch, Job, State } from "@/lib/batch";
import { isUnread, isUnsorted, newJob } from "@/lib/batch-scan";
import { withDemoBooks } from "@/lib/demo-catalog";
import { ApiError } from "@/lib/errors";
import { getMode } from "@/lib/session";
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

/** Sends one classify job, in the same way. Duplicates in the demo Catalog are found here: the server cannot see it. */
export async function classify(job: Job, items: ClassifyInput[], options: SendOptions = {}): Promise<ClassifyItem[]> {
  // Only these fields: the server refuses any other.
  const texts = items.map(({ id, title, author, publisher }) => ({ id, title, author, publisher }));
  const sorted = await send<ClassifyItem>("/api/classify", job, texts, options);
  return getMode() === "demo" ? withDemoBooks(texts, sorted) : sorted;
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

type Draft = {
  dispatch: (action: Action) => State;
  stored: () => Promise<void>;
  getPhoto: (coverId: string) => Promise<Blob | undefined>;
};

/** The server may have the answer: the same request is sent again later. */
const UNCLEAR = ["offline", "timeout", "unreachable", "rate_limited"];

/**
 * **Scan** and **Continue scan**: reads what is unread, group by group, then sorts what is unsorted.
 * Ends in `review`. Throws what went wrong. After `signal` it changes nothing any more: the batch stays
 * in `scanning`, as after a reload.
 */
export async function runScan({ dispatch, stored, getPhoto }: Draft, options: SendOptions = {}): Promise<void> {
  const { signal, stop } = options;
  try {
    let batch = dispatch({ type: "scan/start" }).current;
    /** By cover, because a retake gives the row another one. */
    const photos = new Map<string, Blob>();
    for (const { coverId } of batch.rows.filter(isUnread)) {
      const photo = await getPhoto(coverId);
      if (photo) photos.set(coverId, photo);
      signal?.throwIfAborted();
    }
    const missing = batch.rows.filter((row) => isUnread(row) && !photos.has(row.coverId)).map((row) => row.id);
    batch = dispatch({ type: "scan/photos", missing }).current;

    // Never the same row twice in one scan, whatever a reply leaves out.
    const asked = new Set<string>();
    while (batch.phase === "scanning" && !stop?.aborted) {
      const job = batch.job ?? nextJob(batch, photos, asked);
      if (!job) break;
      const rows = job.rowIds.flatMap((id) => batch.rows.find((row) => row.id === id) ?? []);
      dispatch({ type: "scan/send", job });
      await stored();
      signal?.throwIfAborted();
      const { requestId } = job;
      if (job.kind === "extract") {
        job.rowIds.forEach((id) => asked.add(id));
        const items = await extract(job, rows.map(({ id, coverId }) => ({ id, photo: photos.get(coverId)! })), options);
        signal?.throwIfAborted();
        batch = dispatch({ type: "scan/read", requestId, items }).current;
      } else {
        const items = await classify(job, rows, options);
        signal?.throwIfAborted();
        dispatch({ type: "scan/sorted", requestId, items });
        break;
      }
    }
    dispatch({ type: "scan/end", keepJob: false });
  } catch (error) {
    if (signal?.aborted) return;
    // Without a status nothing was answered, such as when there is no sign-in to send it with.
    const refused = error instanceof ApiError && error.status !== null && !UNCLEAR.includes(error.code);
    dispatch({ type: "scan/end", keepJob: !refused });
    // **Stop** while it was waiting.
    if (stop?.aborted && error instanceof ApiError && error.code === "rate_limited") return;
    throw error;
  }
}

function nextJob({ rows }: Batch, photos: Map<string, Blob>, asked: Set<string>): Job | null {
  const unread = rows.filter((row) => isUnread(row) && photos.has(row.coverId) && !asked.has(row.id));
  if (unread.length) {
    const [group] = groups(unread.map((row) => ({ row, photo: photos.get(row.coverId)! })));
    return newJob("extract", group.map(({ row }) => row));
  }
  const unsorted = rows.filter(isUnsorted);
  return unsorted.length ? newJob("classify", unsorted) : null;
}
