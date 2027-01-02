"use client";

import { useState } from "react";

import { Actions, CARD, Done, Press, Some, whereWords } from "@/components/import/check-first";
import { Field } from "@/components/ui/field";
import { count } from "@/lib/batch-review";
import type { ImportBlock } from "@/lib/import";
import {
  type ChangedRow,
  fileWords,
  keepRow,
  rowKey,
  rowWords,
  type Seen,
  undoRow,
  withFix,
  type Work,
} from "@/lib/import-check";

/** With more rows than this there is a search field. */
const MANY = 20;

type Props = {
  rows: ChangedRow[];
  seen: Seen;
  blocks: ImportBlock[];
  work: Work;
  locked: boolean;
  onChange: (work: Work) => void;
};

/** Every row with a fix of the last check. Each one can be taken back alone. */
export function YourChanges({ rows, ...shared }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const found = rows.filter((row) =>
    [row, row.fix].some(({ title, author }) => `${title ?? ""} ${author ?? ""}`.toLowerCase().includes(wanted)),
  );
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-2xl border border-line px-3"
    >
      <summary className="min-h-11 cursor-pointer py-3">
        <span className="font-medium">Your changes</span>{" "}
        <span className="text-sm text-muted">{count(rows.length, "row")}</span>
      </summary>
      {open && (
        <div className="grid gap-3 pb-3">
          <p className="text-sm">The rows that you changed or do not import. With Undo a row is again as in the file.</p>
          {rows.length > MANY && (
            <Field label="Search your changes">
              {(props) => (
                <input
                  {...props}
                  type="search"
                  autoComplete="off"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
            </Field>
          )}
          {!found.length && <p className="text-sm">No row matches.</p>}
          <Some items={found}>{(row) => <Changed key={rowKey(row)} row={row} {...shared} />}</Some>
        </div>
      )}
    </details>
  );
}

function Changed({ row, seen, blocks, work, locked, onChange }: Omit<Props, "rows"> & { row: ChangedRow }) {
  const key = rowKey(row);
  const undone = work.undone.includes(key);
  const fix = undone ? {} : { ...row.fix, ...seen.changes[key] };
  const now = withFix(row, fix);
  const old = fileWords(row, fix);
  // Author and publisher of a whole series are also set where they were right already.
  const said = undone ? "As in the file again." : fix.skip ? "Not imported." : old ? `Changed. ${old}` : "Right in the file.";
  return (
    <div role="group" aria-labelledby={`changed-${key}`} tabIndex={-1} className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-60 gap-2">
          <div className={fix.skip ? "text-muted" : ""}>
            <p id={`changed-${key}`} className="font-medium wrap-anywhere">
              {now.title || "No title"}
            </p>
            <p className="text-sm wrap-anywhere">{rowWords(now)}</p>
            <p className="text-sm wrap-anywhere text-muted">{whereWords(row, blocks)}</p>
          </div>
          <Done>{said}</Done>
        </div>
        <Actions
          locked={locked}
          onUndo={undone ? () => onChange(keepRow(work, key)) : undefined}
          undoWords="Keep my change"
        >
          <Press locked={locked} onPress={() => onChange(undoRow(work, key))}>
            Undo
          </Press>
        </Actions>
      </div>
    </div>
  );
}
