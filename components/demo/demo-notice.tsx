"use client";

import { Notice } from "@/components/ui/notice";
import { useMode } from "@/lib/session";

/** In demo only: where the photos go, and the daily limit. Always there, so also before the first photo is sent. */
export function DemoNotice() {
  if (useMode() !== "demo") return null;
  return (
    <Notice tone="warn">
      <p>
        Photos are sent to Google to be read. On its free plan, Google may use them to improve its products. Do not
        photograph anything private. Your results stay in this browser.
      </p>
      <p className="mt-2">The demo allows 2 batches a day.</p>
    </Notice>
  );
}
