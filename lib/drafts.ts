import { type DBSchema, type IDBPDatabase, openDB } from "idb";

import type { Batch, State } from "@/lib/batch";

/** The batches and photos kept in this browser. Nothing is read across owner keys. */

export const DB_NAME = "lkks";
export const DB_VERSION = 1;
/** Store names with their options. `demo_books` belongs to the demo Catalog. */
export const STORES = { batches: {}, covers: {}, demo_books: { keyPath: "id" } } as const;

interface Schema extends DBSchema {
  batches: { key: [ownerKey: string, slot: "current" | "next"]; value: Batch };
  covers: { key: [ownerKey: string, coverId: string]; value: Blob };
  demo_books: { key: string; value: { id: string } };
}

let opened: Promise<IDBPDatabase<Schema>> | null = null;

/** The open database. Opened again after the browser closed it. */
export function database(): Promise<IDBPDatabase<Schema>> {
  const forget = () => void (opened = null);
  opened ??= openDB<Schema>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      for (const [name, options] of Object.entries(STORES)) {
        db.createObjectStore(name as keyof typeof STORES, options);
      }
    },
    terminated: forget,
  }).catch((error) => {
    forget();
    throw error;
  });
  return opened;
}

/** Every key of one owner: an array sorts after any string. */
const allOf = (ownerKey: string) => IDBKeyRange.bound([ownerKey], [ownerKey, []]);

/**
 * A page that is being closed cannot finish a write to IndexedDB. The last change is then left in
 * `localStorage`, which is written at once, until the next write to IndexedDB works.
 */
const lastKey = (ownerKey: string) => `lkks-last:${ownerKey}`;
export const keepLast = (ownerKey: string, state: State) =>
  localStorage.setItem(lastKey(ownerKey), JSON.stringify(state));
export const dropLast = (ownerKey: string) => globalThis.localStorage?.removeItem(lastKey(ownerKey));

function readLast(ownerKey: string): State | null {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(lastKey(ownerKey)) ?? "null");
  } catch {
    return null; // Damaged: the batch in IndexedDB is the best there is.
  }
}

export async function loadState(ownerKey: string): Promise<State | null> {
  const state = readLast(ownerKey);
  if (state) {
    await storeState(ownerKey, state).then(
      () => dropLast(ownerKey),
      () => {}, // Still in `localStorage`.
    );
    return state;
  }
  const tx = (await database()).transaction("batches");
  const [current, next] = await Promise.all([tx.store.get([ownerKey, "current"]), tx.store.get([ownerKey, "next"])]);
  return current ? { current, next: next ?? null } : null;
}

export async function storeState(ownerKey: string, { current, next }: State): Promise<void> {
  const tx = (await database()).transaction("batches", "readwrite");
  await Promise.all([
    tx.store.put(current, [ownerKey, "current"]),
    next ? tx.store.put(next, [ownerKey, "next"]) : tx.store.delete([ownerKey, "next"]),
    tx.done,
  ]);
}

export async function getPhoto(ownerKey: string, coverId: string): Promise<Blob | undefined> {
  return (await database()).get("covers", [ownerKey, coverId]);
}

export async function putPhoto(ownerKey: string, coverId: string, photo: Blob): Promise<void> {
  await (await database()).put("covers", photo, [ownerKey, coverId]);
}

export async function deletePhotos(ownerKey: string, coverIds: string[]): Promise<void> {
  const tx = (await database()).transaction("covers", "readwrite");
  await Promise.all([...coverIds.map((id) => tx.store.delete([ownerKey, id])), tx.done]);
}

/** Every batch and photo of one owner, for signing out. */
export async function deleteAll(ownerKey: string): Promise<void> {
  dropLast(ownerKey);
  const tx = (await database()).transaction(["batches", "covers"], "readwrite");
  await Promise.all([
    tx.objectStore("batches").delete(allOf(ownerKey)),
    tx.objectStore("covers").delete(allOf(ownerKey)),
    tx.done,
  ]);
}
