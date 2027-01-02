import { useMemo } from "react";

import { api, apiFile } from "@/lib/api";
import { demoCatalog } from "@/lib/demo-catalog";
import { useMode } from "@/lib/session";
import { useTaxonomy } from "@/lib/taxonomy";
import type { Book, BookChanges, BookPage } from "@/lib/types";

/** An event of `window`: a save has ended, maybe while the Catalog is on the screen already. */
export const BOOKS_SAVED = "lkks-books-saved";

/** The query of `GET /api/books`. Everything left out means no filter, sorted by title, page 1. */
export type Filter = {
  q?: string;
  genre_id?: string;
  subgenre_id?: string;
  sort?: "title" | "copies";
  page?: number;
};

export interface CatalogSource {
  list(filter: Filter, signal?: AbortSignal): Promise<BookPage>;
  edit(id: string, changes: BookChanges): Promise<Book>;
  remove(id: string): Promise<void>;
  /** Not in demo. */
  exportCsv?(filter: Filter): Promise<Blob>;
}

/** The filter as a query: for the API, and for the address of the Catalog page. Equal filters give equal text. */
export function filterQuery({ q, genre_id, subgenre_id, sort, page }: Filter): string {
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (genre_id) query.set("genre_id", genre_id);
  if (subgenre_id) query.set("subgenre_id", subgenre_id);
  if (sort === "copies") query.set("sort", sort);
  if (page && page > 1) query.set("page", String(page));
  return query.toString();
}

const book = (id: string) => `/api/books/${encodeURIComponent(id)}`;

/** The owner's Catalog, from the API. */
const apiCatalog: CatalogSource = {
  list: (filter, signal) => api(`/api/books?${filterQuery(filter)}`, { signal }),
  edit: (id, changes) => api(book(id), { method: "PATCH", body: changes }),
  remove: (id) => api(book(id), { method: "DELETE" }),
  exportCsv: (filter) => apiFile(`/api/books/export?${filterQuery({ ...filter, page: 1 })}`),
};

export function useCatalogSource(): CatalogSource {
  const demo = useMode() === "demo";
  const { genres } = useTaxonomy();
  return useMemo(() => (demo ? demoCatalog(genres ?? []) : apiCatalog), [demo, genres]);
}
