import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { newRow, type Row } from "@/lib/batch";
import { removePhotos, signPhotos, uploadPhotos } from "@/lib/photos";
import { saveRows } from "@/lib/save";

const storage = vi.hoisted(() => ({
  upload: vi.fn(),
  createSignedUrls: vi.fn(),
  remove: vi.fn(),
  getSession: vi.fn(),
  api: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  supabase: {
    auth: { getSession: storage.getSession },
    storage: {
      from: (name: string) => {
        expect(name).toBe("covers");
        return storage;
      },
    },
  },
}));
vi.mock("@/lib/api", () => ({ api: storage.api }));

const photo = new Blob(["photo"], { type: "image/jpeg" });
const getPhoto = async () => photo;
const rows = (count: number) => Array.from({ length: count }, () => newRow());
const receipts = (list: Row[]) => list.map((row) => row.receipt);
const pathOf = (row: Row) => `user/${row.receipt}.jpg`;
const fine = { data: {}, error: null };
const broken = { data: null, error: new Error("500") };

beforeEach(() => {
  vi.resetAllMocks();
  storage.getSession.mockResolvedValue({ data: { session: { user: { id: "user" } } } });
  storage.upload.mockResolvedValue(fine);
});
afterEach(() => void vi.useRealTimers());

test("uploads every photo to its own path, at most four at once", async () => {
  let open = 0;
  let most = 0;
  storage.upload.mockImplementation(async () => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open--;
    return fine;
  });
  const list = rows(10);
  expect((await uploadPhotos(list, getPhoto)).sort()).toEqual(receipts(list).sort());
  expect(most).toBe(4);
  expect(storage.upload.mock.calls.map(([path]) => path).sort()).toEqual(list.map(pathOf).sort());
  expect(storage.upload).toHaveBeenCalledWith(pathOf(list[0]), photo, { upsert: true });
});

test("tries each twice, and a photo that fails does not stop the others", async () => {
  const [once, always, missing, unreadable, good] = rows(5);
  const tries = new Map<string, number>();
  storage.upload.mockImplementation(async (path: string) => {
    const n = (tries.get(path) ?? 0) + 1;
    tries.set(path, n);
    if (path === pathOf(always)) return broken;
    if (path === pathOf(once) && n === 1) return broken;
    return fine;
  });
  const get = async (coverId: string) => {
    if (coverId === unreadable.coverId) throw new Error("storage of the browser");
    return coverId === missing.coverId ? undefined : photo;
  };
  const kept = await uploadPhotos([once, always, missing, unreadable, good], get);
  expect(kept.sort()).toEqual(receipts([once, good]).sort());
  expect(Object.fromEntries(tries)).toEqual({ [pathOf(once)]: 2, [pathOf(always)]: 2, [pathOf(good)]: 1 });
});

test("a save that is tried again sends only what is missing, and a retake", async () => {
  const [there, lost, retaken] = rows(3);
  storage.upload.mockImplementation(async (path: string) => (path === pathOf(lost) ? broken : fine));
  expect((await uploadPhotos([there, lost, retaken], getPhoto)).sort()).toEqual(receipts([there, retaken]).sort());

  storage.upload.mockClear();
  storage.upload.mockResolvedValue(broken);
  const second = [there, lost, { ...retaken, coverId: "another" }];
  expect(await uploadPhotos(second, getPhoto)).toEqual([there.receipt]);
  const sent = new Set(storage.upload.mock.calls.map(([path]) => path));
  expect(sent).toEqual(new Set([pathOf(lost), pathOf(retaken)]));
});

test("never throws, also without a session or when Supabase throws", async () => {
  storage.upload.mockRejectedValue(new Error("no connection"));
  expect(await uploadPhotos(rows(2), getPhoto)).toEqual([]);
  storage.getSession.mockResolvedValue({ data: { session: null } });
  expect(await uploadPhotos(rows(2), getPhoto)).toEqual([]);
  storage.getSession.mockRejectedValue(new Error("no connection"));
  expect(await uploadPhotos(rows(2), getPhoto)).toEqual([]);
  expect(await uploadPhotos([], getPhoto)).toEqual([]);
});

test("gives up when nothing arrives for 30 seconds, and not while photos still arrive", async () => {
  vi.useFakeTimers();
  const list = rows(9);
  // One by one, every 20 seconds: slow, but it goes on. The last one hangs.
  let last = Promise.resolve();
  storage.upload.mockImplementation((path: string) => {
    if (path === pathOf(list[8])) return new Promise(() => {});
    last = last.then(() => new Promise((resolve) => setTimeout(resolve, 20_000)));
    return last.then(() => fine);
  });
  const ended = vi.fn();
  const kept = uploadPhotos(list, getPhoto).finally(ended);
  await vi.advanceTimersByTimeAsync(8 * 20_000 + 29_000);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect((await kept).sort()).toEqual(receipts(list.slice(0, 8)).sort());

  storage.upload.mockClear();
  storage.upload.mockReturnValue(new Promise(() => {}));
  const none = uploadPhotos(rows(30), getPhoto);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await none).toEqual([]);
  expect(storage.upload).toHaveBeenCalledTimes(4);
});

test("the save says which photos there are", async () => {
  storage.api.mockResolvedValue({ items: [] });
  const list = rows(2);
  await saveRows(list, [list[1].receipt]);
  expect(storage.api.mock.calls[0][1].body.items.map((item: { photo: boolean }) => item.photo)).toEqual([false, true]);
});

test("links for an hour, in one request, without the photos that are gone", async () => {
  storage.createSignedUrls.mockResolvedValue({
    data: [
      { path: "user/a.jpg", signedUrl: "https://storage/a", error: null },
      { path: "user/b.jpg", signedUrl: null, error: "not found" },
    ],
    error: null,
  });
  expect(await signPhotos(["user/a.jpg", "user/b.jpg"])).toEqual(new Map([["user/a.jpg", "https://storage/a"]]));
  expect(storage.createSignedUrls.mock.calls).toEqual([[["user/a.jpg", "user/b.jpg"], 3600]]);
  storage.createSignedUrls.mockResolvedValue({ data: null, error: new Error("down") });
  await expect(signPhotos(["user/a.jpg"])).rejects.toThrow("down");
});

test("a failed removal is ignored, and nothing is asked without photos", async () => {
  storage.remove.mockRejectedValue(new Error("down"));
  await removePhotos(["user/a.jpg"]);
  expect(storage.remove).toHaveBeenCalledWith(["user/a.jpg"]);
  await removePhotos([]);
  expect(storage.remove).toHaveBeenCalledTimes(1);
});
