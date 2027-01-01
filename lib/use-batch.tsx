"use client";

import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { type Action, newState, reduce, type State } from "@/lib/batch";
import * as drafts from "@/lib/drafts";
import { useTaxonomy } from "@/lib/taxonomy";

const SAVE_DELAY = 300;

type BatchContext = {
  state: State;
  /** Applied at once: `stored()` right after it includes the change. */
  dispatch: (action: Action) => void;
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
  private writing: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly ownerKey: string,
    private state: State,
    private readonly show: (shown: { state: State; ready: boolean }) => void,
  ) {}

  async load() {
    // Storage that cannot be read must not stop the app.
    const found = await drafts.loadState(this.ownerKey).catch(() => null);
    this.state = found ?? this.state;
    this.saved = this.state;
    this.ready = true;
    this.show({ state: this.state, ready: true });
  }

  dispatch = (action: Action) => {
    const next = reduce(this.state, action);
    if (!this.ready || next === this.state) return;
    this.state = next;
    this.show({ state: next, ready: true });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.stored().catch(() => {}), SAVE_DELAY);
  };

  stored = (): Promise<void> => {
    clearTimeout(this.timer);
    const write = async () => {
      const { state } = this;
      if (!this.ready || state === this.saved) return;
      await drafts.storeState(this.ownerKey, state);
      this.saved = state;
    };
    return (this.writing = this.writing.then(write, write));
  };

  clear = async ({ all = false } = {}) => {
    const photos = this.state.current.rows.map((row) => row.coverId);
    this.dispatch({ type: "clear" });
    if (all) this.dispatch({ type: "clear" });
    await this.stored();
    await (all ? drafts.deleteAll(this.ownerKey) : drafts.deletePhotos(this.ownerKey, photos));
  };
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
    const store = () => void draft.stored().catch(() => {});
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", store);
    return () => {
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", store);
      store();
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
    getPhoto: (coverId) => drafts.getPhoto(ownerKey, coverId),
    putPhoto: (coverId, photo) => drafts.putPhoto(ownerKey, coverId, photo),
    clear: draft.clear,
    locked: false,
  };
  return <Context value={value}>{children}</Context>;
}
