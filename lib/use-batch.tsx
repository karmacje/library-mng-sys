"use client";

import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { type Action, newState, reduce, type State } from "@/lib/batch";
import * as drafts from "@/lib/drafts";
import { useTaxonomy } from "@/lib/taxonomy";

const SAVE_DELAY = 300;

/** The functions never change between renders. */
type BatchContext = {
  state: State;
  /** Applied at once: `stored()` right after it includes the change. Returns the state after it. */
  dispatch: (action: Action) => State;
  /** Resolves when everything so far is in the browser's storage. Rejects when it cannot be stored. */
  stored: () => Promise<void>;
  getPhoto: (coverId: string) => Promise<Blob | undefined>;
  putPhoto: (coverId: string, photo: Blob) => Promise<void>;
  /** Deletes `current` and its photos, then `next` takes its place. `all`: deletes both, for signing out. */
  clear: (options?: { all?: boolean }) => Promise<void>;
  /** The batch is open in another tab: nothing may be changed here. */
  locked: boolean;
  /** False until the stored batch has been read. The scan page waits for it. */
  ready: boolean;
};

const Context = createContext<BatchContext | null>(null);

export function useBatch(): BatchContext {
  const value = useContext(Context);
  if (!value) throw new Error("useBatch is used outside of BatchProvider");
  return value;
}

/** The batch on the screen, and the writing of it. Outside React, so that a change counts at once. */
class Draft {
  ready = false;
  private saved: State | null = null;
  /** Why the stored batch could not be read. Nothing is written then, because that would replace it. */
  private unreadable: unknown = null;
  private writing: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ownerKey: string,
    private state: State,
    private readonly show: (shown: { state: State; ready: boolean }) => void,
  ) {}

  async load() {
    // Storage that cannot be read must not stop the app.
    const found = await drafts.loadState(this.ownerKey).catch((error) => {
      this.unreadable = error;
      return null;
    });
    this.state = found ?? this.state;
    this.saved = this.state;
    this.ready = true;
    this.show({ state: this.state, ready: true });
  }

  dispatch = (action: Action): State => {
    const next = reduce(this.state, action);
    if (!this.ready || next === this.state) return this.state;
    this.state = next;
    this.show({ state: next, ready: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.stored().catch(() => {}), SAVE_DELAY);
    return next;
  };

  stored = (): Promise<void> => {
    clearTimeout(this.timer);
    const write = async () => {
      const { state } = this;
      if (!this.ready || state === this.saved) return;
      if (this.unreadable) throw this.unreadable;
      await drafts.storeState(this.ownerKey, state);
      this.saved = state;
      if (state === this.state) drafts.dropLast(this.ownerKey);
    };
    return (this.writing = this.writing.then(write, write));
  };

  /** The page may be closed at any moment after this. */
  leave = () => {
    if (!this.ready || this.unreadable || this.state === this.saved) return;
    try {
      drafts.keepLast(this.ownerKey, this.state);
    } catch {
      // Full. The write below is the only chance left.
    }
    void this.stored().catch(() => {});
  };

  clear = async ({ all = false } = {}) => {
    const photos = this.state.current.rows.map((row) => row.coverId);
    this.dispatch({ type: "clear" });
    if (!all) {
      await this.stored();
      return drafts.deletePhotos(this.ownerKey, photos);
    }
    this.dispatch({ type: "clear" });
    clearTimeout(this.timer);
    // Nothing is written first: this must work when the storage is full.
    const { state } = this;
    const remove = async () => {
      await drafts.deleteAll(this.ownerKey);
      this.saved = state;
      this.unreadable = null;
    };
    return (this.writing = this.writing.then(remove, remove));
  };

  getPhoto = (coverId: string) => drafts.getPhoto(this.ownerKey, coverId);
  putPhoto = (coverId: string, photo: Blob) => drafts.putPhoto(this.ownerKey, coverId, photo);
}

/** Use it with `key={ownerKey}`: another person means another draft. */
export function BatchProvider({ ownerKey, children }: { ownerKey: string; children: ReactNode }) {
  const { genres } = useTaxonomy();
  const [{ state, ready }, show] = useState(() => ({ state: newState(), ready: false }));
  const [draft] = useState(() => new Draft(ownerKey, state, show));

  const loading = useRef(false);
  useEffect(() => {
    if (!loading.current) void draft.load();
    loading.current = true;
    // `pagehide` alone is not sent when a phone closes the browser in the background.
    window.addEventListener("pagehide", draft.leave);
    document.addEventListener("visibilitychange", draft.leave);
    return () => {
      window.removeEventListener("pagehide", draft.leave);
      document.removeEventListener("visibilitychange", draft.leave);
      draft.leave();
    };
  }, [draft]);

  // The phase too: rows are left alone during a save, and looked at again after it.
  const { phase } = state.current;
  useEffect(() => {
    if (!ready || !genres) return;
    draft.dispatch({ type: "genres", subgenreIds: genres.flatMap((genre) => genre.subgenres.map((s) => s.id)) });
  }, [draft, genres, phase, ready]);

  const value: BatchContext = {
    state,
    ready,
    dispatch: draft.dispatch,
    stored: draft.stored,
    getPhoto: draft.getPhoto,
    putPhoto: draft.putPhoto,
    clear: draft.clear,
    locked: false,
  };
  return <Context value={value}>{children}</Context>;
}
