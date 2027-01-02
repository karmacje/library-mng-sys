"use client";

import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

import type { Action, State } from "@/lib/batch";
import { BatchStore, emptyShown, type Shown } from "@/lib/batch-store";
import { useTaxonomy } from "@/lib/taxonomy";

/** The functions never change between renders. */
type BatchContext = Shown & {
  /** Applied at once: `stored()` right after it includes the change. Returns the state after it. */
  dispatch: (action: Action) => State;
  /** Resolves when everything so far is in the browser's storage. Throws an ApiError when it cannot be stored. */
  stored: () => Promise<void>;
  getPhoto: (coverId: string) => Promise<Blob | undefined>;
  putPhoto: (coverId: string, photo: Blob) => Promise<void>;
  /** Deletes `current` and its photos, then `next` takes its place. `all`: deletes both, for signing out. */
  clear: (options?: { all?: boolean }) => Promise<void>;
  /** Prepares photos and adds them to the open batch. The result is in `adding` and `problems`. */
  addPhotos: (files: Blob[]) => Promise<void>;
  /** Another photo for a cover that was not scanned yet. False: cancelled, or refused, see `problems`. */
  retakePhoto: (rowId: string, file: Blob, cancelled?: AbortSignal) => Promise<boolean>;
  /** Takes out a cover that was not scanned yet. */
  removeCover: (rowId: string) => Promise<void>;
  closeProblems: () => void;
  /** Reads the stored batch again after `broken`. */
  tryAgain: () => Promise<void>;
};

const Context = createContext<BatchContext | null>(null);

export function useBatch(): BatchContext {
  const value = useContext(Context);
  if (!value) throw new Error("useBatch is used outside of BatchProvider");
  return value;
}

/** Make a new one for another `ownerKey`, with a `key` here or further up: another person means another draft. */
export function BatchProvider({ ownerKey, children }: { ownerKey: string; children: ReactNode }) {
  const { genres } = useTaxonomy();
  const [shown, show] = useState(emptyShown);
  const [store] = useState(() => new BatchStore(ownerKey, shown, show));

  useEffect(() => {
    let close = store.open();
    // `pagehide` alone is not sent when a phone closes the browser in the background.
    const away = () => close();
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) close = store.open();
    };
    document.addEventListener("visibilitychange", store.leave);
    window.addEventListener("pagehide", away);
    window.addEventListener("pageshow", back);
    return () => {
      document.removeEventListener("visibilitychange", store.leave);
      window.removeEventListener("pagehide", away);
      window.removeEventListener("pageshow", back);
      close();
    };
  }, [store]);

  // Chosen photos are not stored until they are prepared: the browser asks before it closes the page.
  const adding = !!shown.adding;
  useEffect(() => {
    if (!adding) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [adding]);

  // The phase too: rows are left alone during a save, and looked at again after it.
  const { ready, locked, state } = shown;
  const { phase } = state.current;
  useEffect(() => {
    if (!ready || !genres) return;
    store.dispatch({ type: "genres", subgenreIds: genres.flatMap((genre) => genre.subgenres.map((s) => s.id)) });
  }, [store, genres, phase, ready]);

  const value: BatchContext = {
    ...shown,
    // A locked batch has been read as well, as far as the screen needs it.
    ready: ready || locked,
    dispatch: store.dispatch,
    stored: store.stored,
    getPhoto: store.getPhoto,
    putPhoto: store.putPhoto,
    clear: store.clear,
    addPhotos: store.addPhotos,
    retakePhoto: store.retakePhoto,
    removeCover: store.removeCover,
    closeProblems: store.closeProblems,
    tryAgain: store.tryAgain,
  };
  return <Context value={value}>{children}</Context>;
}
