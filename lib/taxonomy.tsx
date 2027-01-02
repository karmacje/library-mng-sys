"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { api } from "@/lib/api";
import { ApiError, CODES, toApiError } from "@/lib/errors";
import { useMessages } from "@/lib/messages";
import type { Genre, Taxonomy, TaxonomyChange } from "@/lib/types";

type TaxonomyContext = {
  /** In display order. Null until the list has been loaded. */
  genres: Genre[] | null;
  /**
   * Loads the list again and returns the one that is shown now. Throws an ApiError, and then keeps the old list.
   * An answer that is older than the list on the screen is not shown.
   */
  reload: () => Promise<Genre[]>;
  /** Shows a list that the server sent, everywhere at once. */
  replace: (genres: Genre[]) => void;
};

/** For the genre editor only. Kept here, so that a change which is still running counts on every screen. */
type EditorContext = {
  /** A change is running: no other one can be sent. */
  changing: boolean;
  /** The last try to load the list did not work. */
  failed: boolean;
  /**
   * Sends one change. When it returns the new list, that list is on the screen. Null: another change was still
   * running, so this one was not sent. Throws an ApiError; the message of `invalid_input` is in words for the user.
   */
  change: (change: TaxonomyChange) => Promise<Genre[] | null>;
};

const Context = createContext<TaxonomyContext | null>(null);
const Editor = createContext<EditorContext | null>(null);

export function useTaxonomy(): TaxonomyContext {
  const value = useContext(Context);
  if (!value) throw new Error("useTaxonomy is used outside of TaxonomyProvider");
  return value;
}

export function useTaxonomyEditor(): EditorContext {
  const value = useContext(Editor);
  if (!value) throw new Error("useTaxonomyEditor is used outside of TaxonomyProvider");
  return value;
}

/** The one genre list of the app. */
export function TaxonomyProvider({ children }: { children: ReactNode }) {
  const [genres, show] = useState<Genre[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [changing, setChanging] = useState(false);
  const { showError } = useMessages();

  /** `asked` counts the requests and the new lists. `shown` is the number of the list on the screen. */
  const latest = useRef({ asked: 0, shown: 0, genres: [] as Genre[] });
  const running = useRef(false);
  /** The last change whose answer never came, so that it may have worked, and the list from before it. */
  const lost = useRef({ body: "", before: [] as Genre[] });

  const put = useCallback((number: number, list: Genre[]) => {
    if (number > latest.current.shown) {
      latest.current.shown = number;
      latest.current.genres = list;
      show(list);
      setFailed(false);
    }
    return latest.current.genres;
  }, []);

  const replace = useCallback((list: Genre[]) => void put(++latest.current.asked, list), [put]);

  const reload = useCallback(() => {
    const number = ++latest.current.asked;
    return api<Taxonomy>("/api/taxonomy").then(
      (list) => put(number, list.genres),
      (error) => {
        setFailed(true);
        throw error;
      },
    );
  }, [put]);

  const change = useCallback(
    async (wanted: TaxonomyChange) => {
      if (running.current) return null;
      running.current = true;
      setChanging(true);
      const body = JSON.stringify(wanted);
      const again = lost.current.body === body;
      const before = again ? lost.current.before : latest.current.genres;
      if (again) lost.current = { body: "", before: [] };
      try {
        const list = (await api<Taxonomy>("/api/taxonomy", { body: wanted })).genres;
        flushSync(() => replace(list));
        return list;
      } catch (reason) {
        const error = toApiError(reason);
        // The second time it is still not known, until the list below has come.
        if (again || error.status === null || error.status >= 500) lost.current = { body, before };
        // The first time did work after all.
        if (again && error.code === "not_found" && wanted.action.startsWith("delete_") && "id" in wanted) {
          const list = await reload();
          if (!list.some((genre) => [genre, ...genre.subgenres].some(({ id }) => id === wanted.id))) return list;
        }
        if (error.code !== "invalid_input") throw error;
        // Used, but not on the screen: it was added in another tab, or by this very change.
        if ("name" in wanted && !isUsed(wanted, before)) {
          const list = await reload();
          if (again && wanted.action.startsWith("add_") && isUsed(wanted, list)) return list;
        }
        if (again) lost.current = { body: "", before: [] };
        throw new ApiError("invalid_input", inWords(wanted, error), "fix_input", null, null, error.status);
      } finally {
        running.current = false;
        flushSync(() => setChanging(false));
      }
    },
    [reload, replace],
  );

  useEffect(() => {
    reload().catch((error) => showError(error, reload));
  }, [reload, showError]);

  const value = useMemo(() => ({ genres, reload, replace }), [genres, reload, replace]);
  const editor = useMemo(() => ({ changing, failed, change }), [changing, failed, change]);
  return (
    <Context value={value}>
      <Editor value={editor}>{children}</Editor>
    </Context>
  );
}

/** The name that this change gives is in the list, where it has to be the only one. */
function isUsed(change: Extract<TaxonomyChange, { name: string }>, genres: Genre[]): boolean {
  const same = ({ name }: { name: string }) => name.toLowerCase() === change.name.toLowerCase();
  if (change.action === "add_genre" || change.action === "rename_genre") return genres.some(same);
  const isHome = ({ id, subgenres }: Genre) =>
    change.action === "add_subgenre" ? id === change.genre_id : subgenres.some((place) => place.id === change.id);
  return genres.some((genre) => isHome(genre) && genre.subgenres.some(same));
}

/** The database gives no reason. A reason names a field, and comes from the check before it. */
function inWords(change: TaxonomyChange, error: ApiError): string {
  if (error.message !== CODES.invalid_input.what && error.message.includes(": ")) return "This cannot be used.";
  return "name" in change ? "This name is already used." : "This cannot be changed any more.";
}
