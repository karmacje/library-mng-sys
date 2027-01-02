"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { signPhotos } from "@/lib/photos";
import type { Book } from "@/lib/types";

export type PhotoLinks = {
  /** The link to show. Undefined: not here yet. Null: this photo cannot be shown. */
  linkOf: (path: string) => string | null | undefined;
  /** The image did not load: its link may have expired. */
  failed: (path: string) => void;
};

/** Links to the photos of these Books, asked for in one request. Each is signed again once if it stops working. */
export function usePhotos(books: Book[] | undefined): PhotoLinks {
  const [links, setLinks] = useState<ReadonlyMap<string, string | null>>(new Map());
  const renewed = useRef(new Set<string>());
  const paths = books?.flatMap((book) => book.photos) ?? [];

  // Without an answer the links that are here stay: they may still work.
  const sign = (wanted: string[]) =>
    signPhotos(wanted)
      .catch(() => null)
      .then((found) =>
        setLinks((now) => new Map([...now, ...wanted.map((path) => [path, (found ?? now).get(path) ?? null] as const)])),
      );

  const signNew = useEffectEvent(() => {
    const wanted = paths.filter((path) => !links.get(path));
    if (wanted.length) void sign(wanted);
  });
  useEffect(() => signNew(), [books]);

  function failed(path: string) {
    setLinks((now) => new Map(now).set(path, null));
    if (renewed.current.has(path)) return;
    // The others are as old, so one request is enough for all of them.
    const wanted = [...new Set([path, ...paths])];
    for (const one of wanted) renewed.current.add(one);
    void sign(wanted);
  }

  return { linkOf: (path) => links.get(path), failed };
}
