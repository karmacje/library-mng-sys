import { useSyncExternalStore } from "react";

import { ApiError } from "@/lib/errors";

/** `rowId` is null for the whole batch: **Save** and **Discard**. `wait`: seconds left until a busy AI is asked again. */
export type Running = { batchId: string; rowId: string | null; words: string; wait?: number | null };

/*
 * The one request of the review that is running. Outside React: it goes on when the user opens the Catalog
 * and comes back, and a second one must not start meanwhile.
 */
let running: Running | null = null;
const listeners = new Set<() => void>();

function set(next: Running | null) {
  running = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useRunning(batchId: string): Running | null {
  const now = useSyncExternalStore(subscribe, () => running, () => null);
  return now?.batchId === batchId ? now : null;
}

/** Does the work if nothing else is running for this batch. `say` changes the words meanwhile. */
export async function runAlone(what: Running, work: (say: (more: Partial<Running>) => void) => Promise<void>) {
  if (running?.batchId === what.batchId) throw new ApiError("invalid_input", "Another row is still busy", "retry");
  let mine = what;
  set(mine);
  try {
    await work((more) => {
      const shown = running === mine;
      mine = { ...mine, ...more };
      if (shown) set(mine);
    });
  } finally {
    if (running === mine) set(null);
  }
}
