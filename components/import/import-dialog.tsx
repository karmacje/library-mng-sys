"use client";

import { useRef, useState } from "react";

import { ImportFile } from "@/components/import/import-file";
import { ImportStart } from "@/components/import/import-start";
import { Dialog } from "@/components/ui/dialog";

const EXCEL = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** First the earlier imports and **Choose Excel file**, then the chosen file. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ file: File; id: string } | null>(null);
  const stay = useRef<() => boolean>(null);
  function close() {
    // After a second Escape the browser has closed it already.
    if (input.current!.closest("dialog")!.open && stay.current?.()) return;
    onClose();
  }
  const choose = () => input.current!.click();
  return (
    <Dialog open onClose={close} title="Import books" wide={!!chosen}>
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
      {chosen ? (
        <ImportFile key={chosen.id} {...chosen} onChoose={choose} onClose={onClose} stay={stay} />
      ) : (
        <ImportStart onChoose={choose} />
      )}
    </Dialog>
  );
}
