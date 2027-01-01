"use client";

import { Capture } from "@/components/capture/capture";
import { DemoNotice } from "@/components/demo/demo-notice";
import { Review } from "@/components/review/review";
import { Scan } from "@/components/scan/scan";
import { useBatch } from "@/lib/use-batch";

/** Each part decides by itself whether to show. */
export default function ScanPage() {
  const { ready, locked } = useBatch();
  return (
    <div className="grid gap-6">
      <h1 className="text-2xl font-semibold">Scan</h1>
      <DemoNotice />
      {/* When the batch is open in another tab, Capture says so and the rest stays away. */}
      {ready && <Capture />}
      {ready && !locked && <Scan />}
      {ready && !locked && <Review />}
    </div>
  );
}
