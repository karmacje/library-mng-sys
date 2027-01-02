import { beforeEach, describe, expect, test, vi } from "vitest";

import { type Batch, type Job, newBatch, newRow, reduce, type Row, type State } from "@/lib/batch";
import { isUnread, isUnsorted, newJob } from "@/lib/batch-scan";
import { ApiError } from "@/lib/errors";
import { runScan } from "@/lib/scan";
import type { Book, ClassifyItem, CoverInput, ExtractItem } from "@/lib/types";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api }));
beforeEach(() => void api.mockReset());

const batch = (values: Partial<Batch>): State => ({ current: { ...newBatch(), ...values }, next: null });
const cover = (values: Partial<ExtractItem> = {}): ExtractItem => ({
  id: "a",
  status: "ready",
  title: "Dune",
  author: "Frank Herbert",
  publisher: "Ace",
  confidence: 0.9,
  field_confidence: { title: 0.9, author: 0.9, publisher: 0.9 },
  ...values,
});
const blank = { title: "", author: "", publisher: "", confidence: 0, field_confidence: { title: 0, author: 0, publisher: 0 } };
const sorting = (values: Partial<ClassifyItem> = {}): ClassifyItem => ({
  id: "a",
  status: "ready",
  genre_id: "g1",
  subgenre_id: "s1",
  confidence: 0.9,
  duplicate: null,
  ...values,
});
const text = { title: "Dune", author: "Frank Herbert", publisher: "Ace" };
const book = { ...text, id: "b1", copies: 2, genre_id: "g2", genre: "G", subgenre_id: "s2", subgenre: "S" } as Book;

/** The state while the job for these rows is running. */
const running = (kind: Job["kind"], rows: Row[]) => {
  const job = { ...newJob(kind, rows), requestId: "r1" };
  return reduce(reduce(batch({ rows }), { type: "scan/start" }), { type: "scan/send", job });
};
const edit = (state: State, rows: Row[]): State => ({ ...state, current: { ...state.current, rows } });
const read = (state: State, ...items: ExtractItem[]) => reduce(state, { type: "scan/read", requestId: "r1", items });
const sorted = (state: State, ...items: ClassifyItem[]) =>
  reduce(state, { type: "scan/sorted", requestId: "r1", items });

describe("replies", () => {
  const unsure = (values: object) => ({ title: 0.9, author: 0.9, publisher: 0.9, ...values });

  test.each<[string, Partial<ExtractItem>, Partial<Row>]>([
    ["ready", {}, { ...text, read: "ok", check: [] }],
    [
      "a doubtful author and publisher",
      { status: "needs_attention", field_confidence: unsure({ author: 0.74, publisher: 0.1 }) },
      { ...text, read: "ok", check: ["author", "publisher"] },
    ],
    ["exactly 0.75 is enough", { status: "needs_attention", field_confidence: unsure({ title: 0.5, author: 0.75 }) }, { check: ["title"] }],
    [
      "a blank title, and a blank author that does not count",
      { status: "needs_attention", title: "", author: "", field_confidence: unsure({ title: 0, author: 0 }) },
      { title: "", author: "", publisher: "Ace", read: "ok", check: ["title"] },
    ],
    ["only the whole is doubtful", { status: "needs_attention", confidence: 0.5 }, { ...text, check: ["title"] }],
    ["unreadable", { ...blank, status: "unreadable" }, { title: "", read: "unreadable", check: ["title"] }],
    ["non_book", { ...blank, status: "non_book" }, { title: "", read: "non_book", check: ["title"] }],
    ["error", { ...blank, status: "error", error: "refused" }, { read: "error", error: "refused", check: ["title"] }],
  ])("a cover: %s", (_, item, expected) => {
    const row = newRow({ id: "a" });
    const after = read(running("extract", [row]), cover(item)).current;
    expect(after.rows[0]).toMatchObject(expected);
    expect(after.rows[0]).toMatchObject({ receipt: row.receipt, coverId: row.coverId, sorted: false });
    expect(after).toMatchObject({ phase: "scanning", job: null });
  });

  test.each<[string, Partial<ClassifyItem>, Partial<Row>]>([
    ["ready", {}, { subgenreId: "s1", sorted: true, check: ["title"], match: null }],
    ["needs_attention", { status: "needs_attention" }, { subgenreId: "s1", sorted: true, check: ["title", "genre"] }],
    [
      "error",
      { status: "error", genre_id: null, subgenre_id: null, error: "refused" },
      { subgenreId: null, sorted: true, check: ["title", "genre"] },
    ],
    [
      "in the Catalog",
      { subgenre_id: "s2", duplicate: { type: "catalog", book } },
      { subgenreId: "s2", sorted: true, match: book, action: null },
    ],
    ["twice in the batch", { duplicate: { type: "batch", of: "b" } }, { subgenreId: "s1", sorted: true, match: null }],
  ])("a genre: %s", (_, item, expected) => {
    const row = newRow({ id: "a", ...text, read: "ok", check: ["title"] });
    const after = sorted(running("classify", [row]), sorting(item)).current;
    expect(after.rows[0]).toEqual({ ...row, ...expected });
    expect(after.job).toBeNull();
  });

  test("a genre that was lost and is set again is not highlighted any more", () => {
    const row = newRow({ id: "a", ...text, read: "ok", check: ["genre"] });
    expect(sorted(running("classify", [row]), sorting()).current.rows[0].check).toEqual([]);
  });
});

describe("a late reply", () => {
  const [a, b] = [newRow({ id: "a" }), newRow({ id: "b" })];

  test("does not bring back a removed row, and reads the others", () => {
    const state = running("extract", [a, b]);
    const after = read(edit(state, [b]), cover(), cover({ id: "b", title: "Emma" }));
    expect(after.current.rows).toMatchObject([{ id: "b", title: "Emma" }]);
  });

  test("keeps what the user typed, and fills the rest", () => {
    const state = edit(running("extract", [a]), [{ ...a, title: "My title" }]);
    const doubtful = cover({ status: "needs_attention", field_confidence: { title: 0.1, author: 0.1, publisher: 0.9 } });
    expect(read(state, doubtful).current.rows[0]).toMatchObject({
      title: "My title",
      author: "Frank Herbert",
      read: "ok",
      check: ["author"],
    });
    expect(read(state, cover({ ...blank, status: "unreadable" })).current.rows[0]).toMatchObject({
      title: "My title",
      read: "ok",
      check: [],
    });
  });

  test("does not touch a row with another photo, or one that has been read", () => {
    for (const change of [{ coverId: "other" }, { read: "ok", title: "Emma" }] as Partial<Row>[]) {
      const state = edit(running("extract", [a]), [{ ...a, ...change }]);
      expect(read(state, cover()).current.rows[0]).toEqual({ ...a, ...change });
    }
  });

  test("keeps the user's genre; an edited text gets the genre but no Catalog match", () => {
    const row = newRow({ id: "a", ...text, read: "ok" });
    const reply = sorting({ subgenre_id: "s2", duplicate: { type: "catalog", book } });
    const chosen = { ...row, subgenreId: "mine", sorted: true };
    expect(sorted(edit(running("classify", [row]), [chosen]), reply).current.rows[0]).toEqual(chosen);
    const edited = { ...row, title: "Dune Messiah" };
    expect(sorted(edit(running("classify", [row]), [edited]), reply).current.rows[0]).toEqual({
      ...edited,
      subgenreId: "s2",
      sorted: true,
    });
  });

  test("changes nothing in another batch, for another job, or outside a scan", () => {
    const state = running("extract", [a]);
    const other = reduce(state, { type: "clear" });
    const newer = reduce(state, { type: "scan/send", job: newJob("extract", [a]) });
    const ended = reduce(state, { type: "scan/end", keepJob: true });
    for (const now of [other, newer, ended]) expect(read(now, cover())).toBe(now);
  });
});

describe("phases", () => {
  test("a scan starts from collecting or review only, and only a scan can end", () => {
    for (const phase of ["scanning", "saving"] as const) {
      const state = batch({ phase, rows: [newRow()] });
      expect(reduce(state, { type: "scan/start" })).toBe(state);
    }
    for (const phase of ["collecting", "review", "saving"] as const) {
      const state = batch({ phase, rows: [newRow()] });
      if (phase !== "saving") expect(reduce(state, { type: "scan/start" }).current.phase).toBe("scanning");
      expect(reduce(state, { type: "scan/end", keepJob: false })).toBe(state);
      expect(reduce(state, { type: "scan/send", job: newJob("extract", state.current.rows) })).toBe(state);
      expect(reduce(state, { type: "scan/photos", missing: [] })).toBe(state);
    }
  });

  test("the job is kept or cleared at the end", () => {
    const state = running("extract", [newRow()]);
    const { job } = state.current;
    expect(reduce(state, { type: "scan/end", keepJob: true }).current).toMatchObject({ phase: "review", job });
    expect(reduce(state, { type: "scan/end", keepJob: false }).current).toMatchObject({ phase: "review", job: null });
  });

  test("a kept job is used again only when it would be the same request", () => {
    const row = newRow({ id: "a" });
    const book = newRow({ id: "a", ...text, read: "ok" });
    const start = (kind: Job["kind"], rows: Row[], now: Row[], change: Partial<Job> = {}) => {
      const job = { ...newJob(kind, rows), ...change };
      const again = reduce(batch({ phase: "review", rows: now, job }), { type: "scan/start" }).current.job;
      expect([job, null]).toContain(again);
      return again === job;
    };
    expect(start("extract", [row], [row, newRow()])).toBe(true);
    expect(start("extract", [row], [row], { sent: undefined })).toBe(true);
    expect(start("extract", [row], [])).toBe(false);
    expect(start("extract", [row], [{ ...row, coverId: "other" }])).toBe(false);
    expect(start("extract", [row], [{ ...row, read: "ok" }])).toBe(false);
    expect(start("extract", [row], [row], { skipCache: true })).toBe(false);
    expect(start("classify", [book], [{ ...book, copies: 3 }])).toBe(true);
    expect(start("classify", [book], [{ ...book, author: "" }])).toBe(false);
    expect(start("classify", [book], [{ ...book, sorted: true }])).toBe(false);
  });

  test("what is left to read and to sort", () => {
    const rows = [
      newRow(),
      newRow({ read: "ok", title: " " }),
      newRow({ read: "ok", author: "Frank Herbert" }),
      newRow({ read: "ok", title: "Dune", sorted: true }),
      newRow({ read: "unreadable", title: "Typed" }),
    ];
    expect(rows.map(isUnread)).toEqual([true, false, false, false, false]);
    expect(rows.map(isUnsorted)).toEqual([false, false, true, false, false]);
  });
});

describe("a whole scan", () => {
  type Sent = { request_id: string; skip_cache: boolean; items: (CoverInput & { title: string })[] };
  const answer = async (path: string, { body }: { body: Sent }) => ({
    items: body.items.map(({ id }) => (path === "/api/extract" ? cover({ id, title: `Book ${id}` }) : sorting({ id }))),
  });
  const sent = (call: number) => api.mock.calls[call][1].body as Sent;
  const calls = () => api.mock.calls.map(([path, { body }]) => `${path.slice(5)} ${body.items.length}`);

  /** A draft outside of React, with a photo for every row. */
  function draft(rows: Row[], values: Partial<Batch> = {}) {
    const photos = new Map(rows.map((row) => [row.coverId, new Blob([row.id], { type: "image/jpeg" })]));
    let state = batch({ rows, ...values });
    let saved = state;
    return {
      photos,
      batch: () => state.current,
      saved: () => saved.current,
      change: (rows: Row[]) => void (state = edit(state, rows)),
      dispatch: vi.fn((action: Parameters<typeof reduce>[1]) => (state = reduce(state, action))),
      stored: vi.fn(async () => void (saved = state)),
      getPhoto: async (id: string) => photos.get(id),
    };
  }
  const covers = (count: number) => Array.from({ length: count }, (_, n) => newRow({ id: `c${n}` }));

  test("reads in groups and sorts once; each job is stored before it is sent", async () => {
    const it = draft(covers(8));
    api.mockImplementation(async (path, options) => {
      expect(it.saved().job?.requestId).toBe(options.body.request_id);
      expect(it.saved().phase).toBe("scanning");
      return answer(path, options);
    });
    await runScan(it);
    expect(calls()).toEqual(["extract 6", "extract 2", "classify 8"]);
    expect(new Set([0, 1, 2].map((n) => sent(n).request_id)).size).toBe(3);
    expect(it.batch()).toMatchObject({ phase: "review", job: null });
    expect(it.batch().rows.every((row) => row.sorted && row.title === `Book ${row.id}`)).toBe(true);
  });

  test("nothing to sort: no second request", async () => {
    const it = draft(covers(2));
    api.mockImplementation(async (_, { body }) => ({
      items: body.items.map(({ id }: CoverInput) => cover({ ...blank, id, status: "unreadable" })),
    }));
    await runScan(it);
    expect(calls()).toEqual(["extract 2"]);
    expect(it.batch().phase).toBe("review");
  });

  test("a batch that cannot be stored sends nothing", async () => {
    const it = draft(covers(1));
    it.stored.mockRejectedValue(new DOMException("", "QuotaExceededError"));
    await expect(runScan(it)).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
    expect(it.batch().phase).toBe("review");
  });

  test("a photo that is gone is one bad cover", async () => {
    const it = draft(covers(2));
    it.photos.delete(it.batch().rows[0].coverId);
    api.mockImplementation(answer);
    await runScan(it);
    expect(calls()).toEqual(["extract 1", "classify 1"]);
    expect(it.batch().rows[0]).toMatchObject({ read: "error", error: "invalid_model_reply", check: ["title"] });
  });

  test("a row that a reply leaves out is not asked for again in the same scan", async () => {
    const it = draft(covers(1));
    api.mockResolvedValue({ items: [] });
    await runScan(it);
    expect(calls()).toEqual(["extract 1"]);
    expect(it.batch().rows[0].read).toBe("waiting");
  });

  test.each([
    ["offline", null, true],
    ["timeout", 504, true],
    ["unreachable", 502, true],
    ["rate_limited", 429, true],
    ["unauthenticated", null, true],
    ["unauthenticated", 401, false],
    ["quota_exhausted", 429, false],
    ["internal_error", 500, false],
  ])("%s with status %s: the same request again is %s", async (code, status, same) => {
    const it = draft(covers(8));
    api.mockImplementationOnce(answer).mockRejectedValueOnce(new ApiError(code, "", undefined, 3600, null, status));
    await expect(runScan(it)).rejects.toMatchObject({ code });
    expect(it.batch().phase).toBe("review");
    expect(it.batch().rows.filter(isUnread)).toHaveLength(2);
    api.mockImplementation(answer);
    await runScan(it);
    expect(calls()).toEqual(["extract 6", "extract 2", "extract 2", "classify 8"]);
    expect(sent(2).items).toEqual(sent(1).items);
    expect(sent(2).request_id === sent(1).request_id).toBe(same);
  });

  test("a text corrected after a lost reply makes a new request", async () => {
    const it = draft([newRow({ id: "a", ...text, read: "ok" })], { phase: "review" });
    api.mockRejectedValueOnce(new ApiError("offline"));
    await expect(runScan(it)).rejects.toThrow();
    it.change(it.batch().rows.map((row) => ({ ...row, title: "Emma" })));
    api.mockImplementation(answer);
    await runScan(it);
    expect(sent(1).items[0].title).toBe("Emma");
    expect(sent(1).request_id).not.toBe(sent(0).request_id);
  });

  test("Stop: the running request is applied, and nothing more is sent", async () => {
    const it = draft(covers(8));
    const stop = new AbortController();
    api.mockImplementation((path, options) => {
      stop.abort();
      return answer(path, options);
    });
    await runScan(it, { stop: stop.signal });
    expect(calls()).toEqual(["extract 6"]);
    expect(it.batch()).toMatchObject({ phase: "review", job: null });
    expect(it.batch().rows.filter(isUnread)).toHaveLength(2);
  });

  test("Stop while waiting ends at once, without an error, and keeps the job", async () => {
    const it = draft(covers(1));
    const stop = new AbortController();
    api.mockRejectedValue(new ApiError("rate_limited", "", "wait", 60));
    await runScan(it, { stop: stop.signal, onWait: () => stop.abort() });
    expect(it.batch()).toMatchObject({ phase: "review", job: { requestId: sent(0).request_id } });
  });

  test("leaving the page: a late reply changes nothing", async () => {
    const it = draft(covers(8));
    const leave = new AbortController();
    let before;
    api.mockImplementation(async (path, options) => {
      const reply = await answer(path, options);
      leave.abort();
      before = it.batch();
      return reply;
    });
    await runScan(it, { signal: leave.signal });
    expect(calls()).toEqual(["extract 6"]);
    expect(it.batch()).toBe(before);
    expect(it.batch()).toMatchObject({ phase: "scanning", job: { requestId: sent(0).request_id } });
  });
});
