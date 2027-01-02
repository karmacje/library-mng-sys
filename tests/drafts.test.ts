import "fake-indexeddb/auto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { newBatch, newRow, type State } from "@/lib/batch";
import { BatchStore, emptyShown, type Shown } from "@/lib/batch-store";
import {
  database,
  deleteAll,
  deletePhotos,
  getPhoto,
  keepLast,
  loadState,
  putPhoto,
  storeState,
} from "@/lib/drafts";
import { ApiError } from "@/lib/errors";

// The browser does the real work: `capture.spec.ts` tests it.
vi.mock("@/lib/images", () => ({
  prepare: async (file: Blob) => {
    if (!file.type) throw new ApiError("invalid_input", "Not a photo.");
    return file;
  },
}));

const KEYS = ["owner:1", "owner:10", "demo"];
const photo = (text: string) => new Blob([text], { type: "image/jpeg" });

/** A tab of the browser: its store, and what it shows. */
function openTab(ownerKey: string) {
  const tab = { shown: emptyShown() as Shown, close: () => {}, store: null as unknown as BatchStore };
  tab.store = new BatchStore(ownerKey, tab.shown, (shown) => void (tab.shown = shown));
  tab.close = tab.store.open();
  tabs.push(tab);
  return tab;
}
const tabs: { close: () => void }[] = [];
const coverIds = async (ownerKey: string) =>
  (await (await database()).getAllKeys("covers")).filter(([key]) => key === ownerKey).map(([, id]) => id);
const idsOf = ({ current, next }: State) => [current, next].flatMap((batch) => batch?.rows.map((r) => r.coverId) ?? []);

beforeEach(() => Promise.all(KEYS.map(deleteAll)));
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const tab of tabs.splice(0)) tab.close();
  for (const key of KEYS) await navigator.locks.request(`lkks-batch:${key}`, () => {});
});

test("keys are apart", async () => {
  const batches = KEYS.map((title) => ({ ...newBatch(), rows: [newRow({ title })] }));
  for (const [n, key] of KEYS.entries()) {
    await storeState(key, { current: batches[n], next: n ? batches[n] : null });
    await putPhoto(key, "same-cover", photo(key));
  }
  await deleteAll("owner:1");
  expect(await loadState("owner:1")).toBeNull();
  expect(await getPhoto("owner:1", "same-cover")).toBeUndefined();
  for (const [n, key] of KEYS.entries()) {
    if (!n) continue;
    expect(await loadState(key)).toEqual({ current: batches[n], next: batches[n] });
    expect(await (await getPhoto(key, "same-cover"))!.text()).toBe(key);
  }
});

test("the next batch is removed once it is gone", async () => {
  const [current, next] = [newBatch(), newBatch()];
  await storeState("demo", { current, next });
  await storeState("demo", { current: next, next: null });
  expect(await loadState("demo")).toEqual({ current: next, next: null });
});

test("only the named photos are deleted", async () => {
  for (const id of ["a", "b", "c"]) await putPhoto("demo", id, photo(id));
  await deletePhotos("demo", ["a", "c"]);
  const left = await Promise.all(["a", "b", "c"].map((id) => getPhoto("demo", id)));
  expect(left.map(Boolean)).toEqual([false, true, false]);
});

test("the change of a page that was closed wins and is stored, for its own key only", async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  const [stored, last] = [newBatch(), newBatch()].map((current) => ({ current, next: null }));
  for (const key of KEYS) await storeState(key, stored);
  keepLast("demo", last);
  expect(await loadState("demo")).toEqual(last);
  expect(await loadState("owner:1")).toEqual(stored);
  expect(kept.size).toBe(0);
  expect(await loadState("demo")).toEqual(last);
  for (const key of KEYS) kept.set(`lkks-last:${key}`, "{damaged");
  expect(await loadState("demo")).toEqual(last);
  keepLast("demo", stored);
  await deleteAll("demo");
  expect(await loadState("demo")).toBeNull();
});

/** The next writes to `store` fail as they do when the disk is full. */
function fillStorage(store: "batches" | "covers") {
  const put = IDBObjectStore.prototype.put;
  return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
    if (this.name === store) throw new DOMException("full", "QuotaExceededError");
    return put.call(this, value, key);
  });
}

test.each(["covers", "batches"] as const)("full storage (%s)", async (store) => {
  const tab = openTab("owner:1");
  await vi.waitFor(() => expect(tab.shown.ready).toBe(true));
  await tab.store.addPhotos([photo("one"), photo("two")]);
  const before = tab.shown.state;
  expect(before.current.rows).toHaveLength(2);

  const full = fillStorage(store);
  await tab.store.addPhotos([photo("three"), photo("four")]);
  expect(tab.shown.problems).toEqual(["The storage of this browser is full. 2 covers were not added."]);
  expect(tab.shown.adding).toBeNull();
  expect(tab.shown.state).toEqual(before);
  expect(await tab.store.retakePhoto(before.current.rows[0].id, photo("again"))).toBe(false);
  expect(tab.shown.state).toEqual(before);
  expect(tab.shown.problems).toEqual(["The storage of this browser is full."]);

  // What was there is still stored, and everything works again when there is space.
  expect(await loadState("owner:1")).toEqual(before);
  expect(await coverIds("owner:1")).toHaveLength(2);
  full.mockRestore();
  await tab.store.addPhotos([photo("three")]);
  expect(tab.shown.problems).toEqual([]);
  expect((await loadState("owner:1"))!.current.rows).toHaveLength(3);
});

test("covers over the limit and refused files are counted, and the rest is added in order", async () => {
  const tab = openTab("demo");
  await vi.waitFor(() => expect(tab.shown.ready).toBe(true));
  const files = ["a", "b", "c", "d", "e", "f", "g"].map(photo);
  files.splice(1, 0, new File(["x"], "x.pdf"), new File(["y"], "y.pdf"));
  await tab.store.addPhotos(files);
  expect(tab.shown.problems).toEqual(["x.pdf, y.pdf: Not a photo.", "A batch holds 5. 2 covers were not added."]);
  const texts = await Promise.all(idsOf(tab.shown.state).map(async (id) => (await getPhoto("demo", id))!.text()));
  expect(texts.join("")).toBe("abcde");

  // Once the batch is closed, the next one has its own limit.
  const closed = { ...tab.shown.state, current: { ...tab.shown.state.current, phase: "review" as const } };
  tab.store.dispatch({ type: "load", state: closed });
  await tab.store.addPhotos(files.filter((file) => file.type));
  expect(tab.shown.state.current).toBe(closed.current);
  expect(tab.shown.state.next?.rows).toHaveLength(5);
});

test("remove and retake delete the old photo", async () => {
  const tab = openTab("demo");
  await vi.waitFor(() => expect(tab.shown.ready).toBe(true));
  await tab.store.addPhotos([photo("a"), photo("b")]);
  const [a, b] = tab.shown.state.current.rows;
  expect(await tab.store.retakePhoto(a.id, photo("new"))).toBe(true);
  await tab.store.removeCover(b.id);
  const { rows } = tab.shown.state.current;
  expect(rows).toEqual([{ ...a, coverId: rows[0].coverId }]);
  expect(await coverIds("demo")).toEqual([rows[0].coverId]);
  expect(await (await getPhoto("demo", rows[0].coverId))!.text()).toBe("new");
});

test("photos without a row go when the page opens, those of both batches stay", async () => {
  const [current, next] = ["one", "two"].map((coverId) => ({ ...newBatch(), rows: [newRow({ coverId })] }));
  await storeState("owner:1", { current: { ...current, phase: "review" }, next });
  for (const id of ["one", "two", "loose"]) await putPhoto("owner:1", id, photo(id));
  await putPhoto("owner:10", "loose", photo("other owner"));
  const tab = openTab("owner:1");
  await vi.waitFor(() => expect(tab.shown.ready).toBe(true));
  expect((await coverIds("owner:1")).sort()).toEqual(["one", "two"]);
  expect(await coverIds("owner:10")).toEqual(["loose"]);
  // One that is being added when the next tab opens.
  await tab.store.addPhotos([photo("new")]);
  openTab("owner:1");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await coverIds("owner:1")).toHaveLength(3);
});

test("one tab at a time; the next one goes on when the first is closed", async () => {
  const first = openTab("owner:1");
  await vi.waitFor(() => expect(first.shown.ready).toBe(true));
  await first.store.addPhotos([photo("a")]);
  const second = openTab("owner:1");
  const other = openTab("demo");
  await vi.waitFor(() => expect(second.shown.locked).toBe(true));
  expect(second.shown.state).toEqual(first.shown.state);
  expect(other.shown).toMatchObject({ ready: true, locked: false });

  const before = second.shown.state;
  await second.store.addPhotos([photo("b")]);
  await second.store.removeCover(before.current.rows[0].id);
  second.store.dispatch({ type: "add", rows: [newRow()] });
  await expect(second.store.stored()).rejects.toThrow("This batch is open in another tab.");
  await expect(second.store.putPhoto("x", photo("x"))).rejects.toThrow("This batch is open in another tab.");
  expect(second.shown.state).toBe(before);
  expect(await coverIds("owner:1")).toHaveLength(1);

  first.store.dispatch({ type: "add", rows: [newRow({ title: "Last change" })] });
  first.close();
  await vi.waitFor(() => expect(second.shown).toMatchObject({ ready: true, locked: false }));
  expect(second.shown.state.current.rows.map((row) => row.title)).toEqual(["", "Last change"]);
});

test("signing out in a locked tab deletes everything, and the other tab cannot bring it back", async () => {
  const first = openTab("owner:1");
  await vi.waitFor(() => expect(first.shown.ready).toBe(true));
  await first.store.addPhotos([photo("a")]);
  const second = openTab("owner:1");
  await vi.waitFor(() => expect(second.shown.locked).toBe(true));
  await second.store.clear({ all: true });
  first.store.dispatch({ type: "add", rows: [newRow()] });
  await first.store.stored().catch(() => {});
  await vi.waitFor(() => expect(first.shown.state.current.rows).toEqual([]));
  expect(await coverIds("owner:1")).toEqual([]);
  expect((await loadState("owner:1"))?.current.rows ?? []).toEqual([]);
});

test("signing out stops photos that are still being added", async () => {
  const tab = openTab("owner:1");
  await vi.waitFor(() => expect(tab.shown.ready).toBe(true));
  const adding = tab.store.addPhotos(["a", "b", "c", "d"].map(photo));
  await vi.waitFor(() => expect(tab.shown.state.current.rows.length).toBeGreaterThan(0));
  await tab.store.clear({ all: true });
  await adding;
  expect(tab.shown).toMatchObject({ adding: null, problems: [] });
  expect(tab.shown.state.current.rows).toEqual([]);
  expect(await coverIds("owner:1")).toEqual([]);
});

test("a batch that cannot be read is never written over", async () => {
  const stored = { current: { ...newBatch(), rows: [newRow({ title: "Kept" })] }, next: null };
  await storeState("owner:1", stored);
  const get = vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(() => {
    throw new DOMException("damaged", "UnknownError");
  });
  const tab = openTab("owner:1");
  await vi.waitFor(() => expect(tab.shown).toMatchObject({ ready: true, broken: true }));
  await tab.store.addPhotos([photo("a")]);
  await expect(tab.store.stored()).rejects.toThrow("does not work right now");
  expect(tab.shown.state.current.rows).toEqual([]);
  get.mockRestore();
  await tab.store.tryAgain();
  expect(tab.shown).toMatchObject({ broken: false, problems: [] });
  expect(tab.shown.state).toEqual(stored);
});
