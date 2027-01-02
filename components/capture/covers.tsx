"use client";

import { type MouseEvent, useRef } from "react";

import { CoverPhoto } from "@/components/capture/cover-photo";
import { Button } from "@/components/ui/button";
import type { Row } from "@/lib/batch";
import { useBatch } from "@/lib/use-batch";

type Props = { rows: Row[]; folded: boolean; onRetake: (rowId: string) => void };

/** The covers of the open batch, with **Retake** and **Remove**. */
export function Covers({ rows, folded, onRetake }: Props) {
  const { removeCover } = useBatch();
  const list = useRef<HTMLOListElement>(null);
  const removedAt = useRef(-Infinity);

  function remove(event: MouseEvent, n: number) {
    // The next cover moves under the finger: the second half of a double tap must not remove it too.
    if (event.timeStamp - removedAt.current < 500) return;
    removedAt.current = event.timeStamp;
    void removeCover(rows[n].id);
    // The button with the focus is gone.
    requestAnimationFrame(() => {
      const left = list.current?.querySelectorAll<HTMLElement>("[data-remove]") ?? [];
      (left[Math.min(n, left.length - 1)] ?? document.getElementById("capture-title"))?.focus();
    });
  }

  if (!rows.length) return null;
  const covers = (
    <ol ref={list} className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {rows.map(({ id, coverId }, n) => (
        <li key={id} className="grid min-w-0 grid-cols-1 gap-1 rounded-2xl border border-line bg-paper p-2">
          <CoverPhoto coverId={coverId} alt={`Cover ${n + 1}`} />
          <div className="flex flex-wrap items-center justify-between">
            <Button
              variant="plain"
              aria-label={`Retake cover ${n + 1}`}
              onClick={() => onRetake(id)}
              className="px-2!"
            >
              Retake
            </Button>
            <Button
              variant="plain"
              data-remove
              aria-label={`Remove cover ${n + 1}`}
              onClick={(event) => remove(event, n)}
              className="px-2! text-danger!"
            >
              Remove
            </Button>
          </div>
        </li>
      ))}
    </ol>
  );
  if (!folded) return covers;
  return (
    <details>
      <summary className="min-h-11 cursor-pointer rounded-xl py-3 text-sm font-medium text-green">
        {rows.length === 1 ? "1 cover" : `${rows.length} covers`} for the next batch
      </summary>
      {covers}
    </details>
  );
}
