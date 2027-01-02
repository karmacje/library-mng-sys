"use client";

import { useState } from "react";

import { ImportDialog } from "@/components/import/import-dialog";
import { Button } from "@/components/ui/button";
import { useTaxonomy } from "@/lib/taxonomy";

/** **Import**: from an Excel file, and the earlier imports. */
export function ImportButton() {
  const { genres } = useTaxonomy();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" disabled={!genres} onClick={() => setOpen(true)}>
        Import
      </Button>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}
