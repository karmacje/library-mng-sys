"use client";

import { Notice } from "@/components/ui/notice";
import { useBatch } from "@/lib/use-batch";

/** What could not be added. */
export function Problems() {
  const { problems, closeProblems } = useBatch();
  if (!problems.length) return null;

  function close() {
    closeProblems();
    // The button with the focus is gone.
    (document.querySelector<HTMLElement>("dialog[open] button") ?? document.getElementById("capture-title"))?.focus();
  }

  return (
    <Notice tone="error" onClose={close}>
      <ul className="grid gap-1">
        {problems.map((problem) => (
          <li key={problem}>{problem}</li>
        ))}
      </ul>
    </Notice>
  );
}
