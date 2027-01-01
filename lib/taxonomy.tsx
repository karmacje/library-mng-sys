"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { api } from "@/lib/api";
import { useMessages } from "@/lib/messages";
import type { Genre, Taxonomy } from "@/lib/types";

type TaxonomyContext = {
  /** In display order. Null until the list has been loaded. */
  genres: Genre[] | null;
  /** Loads the list again. Throws an ApiError, and then keeps the old list. */
  reload: () => Promise<void>;
  /** Shows a list that the server sent, everywhere at once. */
  replace: (genres: Genre[]) => void;
};

const Context = createContext<TaxonomyContext | null>(null);

export function useTaxonomy(): TaxonomyContext {
  const value = useContext(Context);
  if (!value) throw new Error("useTaxonomy is used outside of TaxonomyProvider");
  return value;
}

/** The one genre list of the app. */
export function TaxonomyProvider({ children }: { children: ReactNode }) {
  const [genres, replace] = useState<Genre[] | null>(null);
  const { showError } = useMessages();

  const reload = useCallback(() => api<Taxonomy>("/api/taxonomy").then((list) => replace(list.genres)), []);

  useEffect(() => {
    reload().catch((error) => showError(error, reload));
  }, [reload, showError]);

  const value = useMemo(() => ({ genres, reload, replace }), [genres, reload]);
  return <Context value={value}>{children}</Context>;
}
