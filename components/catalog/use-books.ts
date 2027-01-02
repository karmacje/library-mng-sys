"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { BOOKS_SAVED, type CatalogSource, type Filter } from "@/lib/catalog-source";
import { type ApiError, toApiError } from "@/lib/errors";
import type { BookPage } from "@/lib/types";

type Answer = { key: string; page: BookPage; error?: undefined } | { key: string; error: ApiError; page?: undefined };

/** The books of a filter, loaded again when it changes. `filter` is null while it is not known yet. */
export function useBooks(source: CatalogSource, filter: Filter | null) {
  const key = filter && JSON.stringify(filter);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [reloading, setReloading] = useState(false);
  const running = useRef<AbortController | null>(null);
  const latest = useRef<(() => Promise<void>) | null>(null);

  /** Stops the request before it, whose answer could otherwise come last. Throws an ApiError. */
  const load = useCallback(async () => {
    running.current?.abort();
    if (key === null) return;
    const stop = (running.current = new AbortController());
    try {
      const page = await source.list(JSON.parse(key), stop.signal);
      if (!stop.signal.aborted) setAnswer({ key, page });
    } catch (reason) {
      if (stop.signal.aborted) return;
      const error = toApiError(reason);
      setAnswer({ key, error });
      throw error;
    }
  }, [source, key]);

  useEffect(() => {
    latest.current = load;
    load().catch(() => {}); // It is in `answer`.
    return () => {
      latest.current = null;
      running.current?.abort();
    };
  }, [load]);

  /** Loads the filter of now, whenever this is called. Throws an ApiError, which is also in `error`. */
  const reload = useCallback(async () => {
    setReloading(true);
    try {
      await latest.current?.();
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    const again = () => void reload().catch(() => {}); // It is in `answer`.
    window.addEventListener(BOOKS_SAVED, again);
    return () => window.removeEventListener(BOOKS_SAVED, again);
  }, [reload]);

  const current = answer?.key === key;
  return {
    /** The last books that arrived. While `loading` they may belong to the filter before. */
    page: answer?.page ?? null,
    error: current ? (answer?.error ?? null) : null,
    /** False: `page` belongs to the filter before. */
    current,
    loading: !current || reloading,
    reload,
  };
}
