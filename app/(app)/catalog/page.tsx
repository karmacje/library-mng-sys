import { Suspense } from "react";

import { Catalog } from "@/components/catalog/catalog";

export default function CatalogPage() {
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Catalog</h1>
      {/* The filters come from the URL, which is only known in the browser. */}
      <Suspense>
        <Catalog />
      </Suspense>
    </div>
  );
}
