import { type DBSchema, type IDBPDatabase, openDB } from "idb";

import type { Batch, State } from "@/lib/batch";
import type { Book } from "@/lib/types";

/** The batches and photos kept in this browser. Nothing is read across owner keys. */

export const DB_NAME = "lkks";
export const DB_VERSION = 1;
/** Store names with their options. `demo_books` belongs to the demo Catalog. */
export const STORES = { batches: {}, covers: {}, demo_books: { keyPath: "id" } } as const;

/** The whole demo Catalog. `receipts` gives the Book of each saved row, null once that Book is deleted. */
export type DemoBooks = { id: string; books: Book[]; receipts: Record<string, string | null> };

interface Schema extends DBSchema {
  batches: { key: [ownerKey: string, slot: "current" | "next"]; value: Batch };
  covers: { key: [ownerKey: string, coverId: string]; value: Blob };
  demo_books: { key: string; value: DemoBooks };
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

/** Changes nothing, so that a page whose batch is open in another tab can look too. */
export async function readState(ownerKey: string): Promise<State | null> {
  const last = readLast(ownerKey);
  if (last) return last;
  const tx = (await database()).transaction("batches");
  const [current, next] = await Promise.all([tx.store.get([ownerKey, "current"]), tx.store.get([ownerKey, "next"])]);
  return current ? { current, next: next ?? null } : null;
}

/** For the page that may change the batch. Also moves what a closed page left behind into the database. */
export async function loadState(ownerKey: string): Promise<State | null> {
  const last = readLast(ownerKey);
  if (!last) return readState(ownerKey);
  await storeState(ownerKey, last).then(
    () => dropLast(ownerKey),
    () => {}, // Still in `localStorage`.
  );
  return last;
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

/** Deletes the photos that no row of either batch has. Only safe while no photo is being added. */
export async function deleteLoosePhotos(ownerKey: string, state: State | null): Promise<void> {
  const rows = state ? [...state.current.rows, ...(state.next?.rows ?? [])] : [];
  const used = new Set(rows.map((row) => row.coverId));
  const keys = await (await database()).getAllKeys("covers", allOf(ownerKey));
  const loose = keys.map(([, coverId]) => coverId).filter((id) => !used.has(id));
  if (loose.length) await deletePhotos(ownerKey, loose);
}

/** Every batch and photo of one owner, for signing out. For **Leave demo** the demo Catalog too. */
export async function deleteAll(ownerKey: string): Promise<void> {
  dropLast(ownerKey);
  const tx = (await database()).transaction(["batches", "covers", "demo_books"], "readwrite");
  await Promise.all([
    tx.objectStore("batches").delete(allOf(ownerKey)),
    tx.objectStore("covers").delete(allOf(ownerKey)),
    ownerKey === "demo" && tx.objectStore("demo_books").clear(),
    tx.done,
  ]);
}
