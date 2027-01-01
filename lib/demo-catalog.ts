import type { CatalogSource } from "@/lib/catalog-source";

const notBuilt = async (): Promise<never> => {
  throw new Error("Not built yet.");
};

/** The demo Catalog, in the `demo_books` store of this browser (FE-9). */
export const demoCatalog: CatalogSource = {
  list: async () => ({ items: [], total: 0, page: 1, pages: 1 }),
  edit: notBuilt,
  remove: notBuilt,
};
