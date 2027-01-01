import "fake-indexeddb/auto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { newBatch, newRow } from "@/lib/batch";
import { deleteAll, deletePhotos, getPhoto, keepLast, loadState, putPhoto, storeState } from "@/lib/drafts";

const KEYS = ["owner:1", "owner:10", "demo"];
const photo = (text: string) => new Blob([text], { type: "image/jpeg" });

beforeEach(() => Promise.all(KEYS.map(deleteAll)));
afterEach(() => vi.unstubAllGlobals());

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
