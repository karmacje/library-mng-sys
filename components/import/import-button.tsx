"use client";

import { useRef, useState } from "react";

import { ImportDialog } from "@/components/import/import-dialog";
import { Button } from "@/components/ui/button";
import { useTaxonomy } from "@/lib/taxonomy";

const EXCEL = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** **Import**: choose an Excel file, look at the preview, and import it. */
export function ImportButton() {
  const { genres } = useTaxonomy();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ file: File; id: string } | null>(null);
  const choose = () => input.current!.click();
  return (
    <>
      <Button variant="secondary" disabled={!genres} onClick={choose}>
        Import
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        accept={EXCEL}
        aria-label="Excel file"
        onChange={(event) => {
          const file = event.target.files![0];
          // Otherwise the same file could not be chosen a second time.
          event.target.value = "";
          if (file) setChosen({ file, id: crypto.randomUUID() });
        }}
      />
      {chosen && (
        <ImportDialog key={chosen.id} {...chosen} onChoose={choose} onClose={() => setChosen(null)} />
      )}
    </>
  );
}
