import "fake-indexeddb/auto";

import { beforeEach, expect, test } from "vitest";

import { newBatch, newRow } from "@/lib/batch";
import { deleteAll, deletePhotos, getPhoto, loadState, putPhoto, storeState } from "@/lib/drafts";

const KEYS = ["owner:1", "owner:10", "demo"];
const photo = (text: string) => new Blob([text], { type: "image/jpeg" });

beforeEach(() => Promise.all(KEYS.map(deleteAll)));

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
