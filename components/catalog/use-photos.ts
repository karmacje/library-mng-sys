"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { LINK_SECONDS, signPhotos } from "@/lib/photos";
import type { Book } from "@/lib/types";

export type PhotoLinks = {
  /** The link to show. Undefined: not here yet. Null: this photo cannot be shown. */
  linkOf: (path: string) => string | null | undefined;
  /** The image did not load: its link may have expired. */
  failed: (path: string) => void;
};

/** Links to the photos of these Books, asked for in one request, and signed again when they have expired. */
export function usePhotos(books: Book[] | undefined): PhotoLinks {
  const [links, setLinks] = useState<ReadonlyMap<string, string | null>>(new Map());
  const signedAt = useRef(new Map<string, number>());
  /** Signed again before an hour was over. If that does not help, the photo cannot be shown. */
  const retried = useRef(new Set<string>());
  const paths = books?.flatMap((book) => book.photos) ?? [];

  // Without an answer the links that are here stay: they may still work.
  const sign = (wanted: string[]) => {
    for (const path of wanted) signedAt.current.set(path, Date.now());
    return signPhotos(wanted)
      .catch(() => null)
      .then((found) =>
        setLinks((now) => new Map([...now, ...wanted.map((path) => [path, (found ?? now).get(path) ?? null] as const)])),
      );
  };

  /** New photos, and those that could not be shown: maybe there was no connection. */
  const signMissing = useEffectEvent(() => {
    const wanted = paths.filter((path) => !links.get(path));
    for (const path of wanted) retried.current.delete(path);
    if (wanted.length) void sign(wanted);
  });
  useEffect(() => signMissing(), [books]);
  useEffect(() => {
    const online = () => signMissing();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  function failed(path: string) {
    setLinks((now) => new Map(now).set(path, null));
    const expired = Date.now() - (signedAt.current.get(path) ?? 0) >= LINK_SECONDS * 1000;
    if (!expired && retried.current.has(path)) return;
    // The others are as old, so one request is enough for all of them. Until it is answered, they too may fail.
    const wanted = [...new Set([path, ...paths])];
    for (const one of wanted) retried.current.add(one);
    void sign(wanted);
  }

  return { linkOf: (path) => links.get(path), failed };
}
