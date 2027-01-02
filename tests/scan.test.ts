import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Job } from "@/lib/batch";
import { ApiError } from "@/lib/errors";
import { classify, type Cover, extract, groups } from "@/lib/scan";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api }));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const job: Job = { requestId: "r1", kind: "classify", rowIds: ["a"], skipCache: false };
const book = { id: "a", title: "Dune", author: "", publisher: "" };
const photoOf = (bytes: number): Cover => ({ id: "x", photo: new Blob([new Uint8Array(bytes)]) });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail("it did not throw"),
    (error) => error,
  );
const refuse = (seconds: number | null, code = "rate_limited") => new ApiError(code, "", "wait", seconds, null, 429);

describe("groups", () => {
  const sizes = (covers: Cover[]) => groups(covers).map((group) => group.length);
  const KB = 1024;

  test("at most six covers, in order", () => {
    const covers = Array.from({ length: 30 }, () => photoOf(100));
    expect(sizes(covers)).toEqual([6, 6, 6, 6, 6]);
    expect(groups(covers).flat()).toEqual(covers);
    expect(sizes(covers.slice(0, 7))).toEqual([6, 1]);
    expect(groups([])).toEqual([]);
  });

  test("at most 4,128,768 bytes of text", () => {
    expect(sizes(Array.from({ length: 6 }, () => photoOf(600 * KB)))).toEqual([5, 1]);
    // 688,128 bytes are 917,504 in base64. 4.5 of them are exactly the limit.
    const full = [...Array.from({ length: 4 }, () => photoOf(688_128)), photoOf(344_064)];
    expect(sizes(full)).toEqual([5]);
    expect(sizes([...full, photoOf(1)])).toEqual([5, 1]);
    expect(sizes([...full.slice(0, 4), photoOf(344_065)])).toEqual([4, 1]);
  });

  test("five demo covers of the largest size are one request", () => {
    expect(sizes(Array.from({ length: 5 }, () => photoOf(600 * KB)))).toEqual([5]);
  });
});

describe("the request", () => {
  test("covers", async () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, n) => n % 256);
    const cover = { id: "a", photo: new Blob([bytes], { type: "image/webp" }) };
    api.mockResolvedValue({ items: ["reply"] });
    expect(await extract({ ...job, kind: "extract", skipCache: true }, [cover])).toEqual(["reply"]);
    const item = { id: "a", mime_type: "image/webp", data: Buffer.from(bytes).toString("base64") };
    const body = { request_id: "r1", skip_cache: true, items: [item] };
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/extract", { body, signal: undefined });
  });

  test("books, with nothing but their text", async () => {
    api.mockResolvedValue({ items: ["reply"] });
    expect(await classify(job, [{ ...book, copies: 2 } as typeof book])).toEqual(["reply"]);
    const body = { request_id: "r1", skip_cache: false, items: [book] };
    expect(api).toHaveBeenCalledExactlyOnceWith("/api/classify", { body, signal: undefined });
  });
});

describe("waiting", () => {
  test("counts down, then sends the same request again", async () => {
    api.mockRejectedValueOnce(refuse(3)).mockResolvedValue({ items: ["reply"] });
    const onWait = vi.fn();
    const reply = classify(job, [book], { onWait });
    await vi.advanceTimersByTimeAsync(2900);
    expect(api).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await reply).toEqual(["reply"]);
    expect(api.mock.calls[1]).toEqual(api.mock.calls[0]);
    expect(onWait.mock.calls.flat()).toEqual([3, 2, 1, null]);
  });

  test("gives up after 3 minutes in total", async () => {
    api.mockImplementation(async () => Promise.reject(refuse(60)));
    const error = failure(classify(job, [book]));
    await vi.advanceTimersByTimeAsync(179_000);
    expect(api).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await error).toMatchObject({ code: "rate_limited", retryAfter: 60 });
    expect(api).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("without a time it waits a minute, and never asks without a pause", async () => {
    for (const [seconds, wait] of [[null, 60], [0, 1]] as const) {
      api.mockReset().mockRejectedValueOnce(refuse(seconds)).mockResolvedValue({ items: [] });
      const reply = classify(job, [book]);
      await vi.advanceTimersByTimeAsync(wait * 1000 - 100);
      expect(api).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(300);
      await reply;
    }
  });

  test("a longer wait and every other error are thrown at once", async () => {
    for (const error of [refuse(61), refuse(20, "quota_exhausted"), new ApiError("offline"), new TypeError("bug")]) {
      api.mockReset().mockRejectedValue(error);
      expect(await failure(classify(job, [book]))).toBe(error);
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  test("the caller can end it: `stop` only the waiting, `signal` everything", async () => {
    for (const option of ["stop", "signal"] as const) {
      const refused = refuse(60);
      api.mockReset().mockRejectedValue(refused);
      const end = new AbortController();
      const onWait = vi.fn();
      const error = failure(classify(job, [book], { [option]: end.signal, onWait }));
      await vi.advanceTimersByTimeAsync(1000);
      end.abort();
      await vi.advanceTimersByTimeAsync(300);
      expect(await error).toBe(option === "stop" ? refused : end.signal.reason);
      expect(onWait).toHaveBeenLastCalledWith(null);
      expect(api).toHaveBeenCalledTimes(1);
    }
  });
});
