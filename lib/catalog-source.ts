import { demoCatalog } from "@/lib/demo-catalog";
import { useMode } from "@/lib/session";
import type { Book, BookChanges, BookPage } from "@/lib/types";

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

const notBuilt = async (): Promise<never> => {
  throw new Error("Not built yet.");
};

/** The owner's Catalog, from the API (FE-6). */
const apiCatalog: CatalogSource = { list: notBuilt, edit: notBuilt, remove: notBuilt, exportCsv: notBuilt };

export const useCatalogSource = (): CatalogSource => (useMode() === "demo" ? demoCatalog : apiCatalog);
