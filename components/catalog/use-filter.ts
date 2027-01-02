"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";

import { type Filter, filterQuery } from "@/lib/catalog-source";
import { useTaxonomy } from "@/lib/taxonomy";
import type { Genre } from "@/lib/types";

/** The API takes no longer search text, and no higher page. */
export const MAX_SEARCH = 200;
const MAX_PAGE = 100_000;

/** The filter in an address. While `genres` is null its IDs are kept as they are; later, unknown ones are left out. */
function parse(params: URLSearchParams, genres: Genre[] | null): Filter {
  const page = Number(params.get("page"));
  const filter: Filter = {
    q: (params.get("q") ?? "").slice(0, MAX_SEARCH).trim(),
    genre_id: params.get("genre_id") || undefined,
    subgenre_id: params.get("subgenre_id") || undefined,
    sort: params.get("sort") === "copies" ? "copies" : "title",
    page: Number.isInteger(page) && page >= 1 && page <= MAX_PAGE ? page : 1,
  };
  if (!genres) return filter;
  const isIt = ({ id }: { id: string }) => id === filter.subgenre_id;
  const genre = genres.find(({ id }) => id === filter.genre_id) ?? genres.find((one) => one.subgenres.some(isIt));
  return { ...filter, genre_id: genre?.id, subgenre_id: genre?.subgenres.find(isIt)?.id };
}

/**
 * The filter lives in the address and nowhere else. Only the text in the search box is kept here, because it is
 * ahead of the address while somebody types.
 */
export function useFilter() {
  const params = useSearchParams();
  const { genres } = useTaxonomy();
  const address = params.toString();
  const filter = parse(params, genres);

  // `written`: the address this hook asked for and has not seen yet.
  // `typing`: this place in the history was made by the search box, so more typing changes it and adds no other.
  const [box, setBox] = useState({ text: filter.q!, address, written: null as string | null, typing: false });
  if (address !== box.address) {
    const own = address === box.written;
    // Back, Forward or a link: the box follows. After our own change it may already hold newer letters.
    setBox(own ? { ...box, address, written: null } : { text: filter.q!, address, written: null, typing: false });
  }

  /** The address now. It is ahead of `params` for a moment after each change. */
  const current = () => parse(new URLSearchParams(window.location.search), genres);

  function write(next: Filter, { replace = false, typing = false } = {}) {
    const query = filterQuery(next);
    setBox((now) => ({ ...now, typing }));
    if (query === filterQuery(current())) return;
    setBox((now) => ({ ...now, written: query }));
    const url = query ? `?${query}` : window.location.pathname;
    // Next passes this on to `useSearchParams`, without asking the server for the page again.
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
  }

  /** Changes the filter and goes to page 1, unless `changes` names a page. Takes along what was just typed. */
  function change(changes: Filter) {
    const now = current();
    const q = box.text.trim();
    write({ ...now, q, page: 1, ...(q === now.q || "q" in changes ? changes : { ...changes, page: 1 }) });
    if (changes.q !== undefined) setText(changes.q);
  }

  const setText = (text: string) => setBox((now) => ({ ...now, text }));

  /** Searches for what is in the box, now. Returns the filter with it. */
  const search = () => {
    const now = current();
    const q = box.text.trim();
    if (q === now.q) return now;
    const next = { ...now, q, page: 1 };
    write(next, { replace: box.typing, typing: true });
    return next;
  };
  const searchLater = useEffectEvent(search);
  useEffect(() => {
    const timer = setTimeout(searchLater, 300);
    return () => clearTimeout(timer);
  }, [box.text]);

  return {
    filter,
    genres,
    /** False while the address names a genre and the genre list is not there yet to look it up. */
    known: !!genres || !(filter.genre_id || filter.subgenre_id),
    change,
    /** The server showed another page than the one asked for, because there are fewer now. */
    correctPage: (page: number) => write({ ...current(), page }, { replace: true, typing: box.typing }),
    text: box.text,
    setText,
    search,
    /** The next search gets its own place in the history. */
    endTyping: () => setBox((now) => ({ ...now, typing: false })),
  };
}
