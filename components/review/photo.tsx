"use client";

import { useEffect, useState } from "react";

import { Dialog } from "@/components/ui/dialog";
import { useBatch } from "@/lib/use-batch";

/** The cover of a row. Tap to enlarge. */
export function Photo({ coverId, row }: { coverId: string; row: number }) {
  const { getPhoto } = useBatch();
  const [shown, setShown] = useState<{ coverId: string; url: string | null }>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    let left = false;
    getPhoto(coverId)
      .catch(() => undefined)
      .then((photo) => {
        if (left) return;
        url = photo ? URL.createObjectURL(photo) : null;
        setShown({ coverId, url });
      });
    return () => {
      left = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [coverId, getPhoto]);

  const size = "h-24 w-18 rounded-lg border border-line bg-background";
  if (shown?.coverId !== coverId) return <div className={size} />;
  const { url } = shown;
  if (!url) return <p className={`${size} grid place-items-center p-1 text-center text-xs text-muted`}>No photo</p>;
  return (
    <>
      <button
        type="button"
        aria-label={`Enlarge the photo of row ${row}`}
        onClick={() => setOpen(true)}
        className={`${size} block cursor-zoom-in overflow-hidden`}
      >
        {/* A photo in this browser: there is nothing for Next to make smaller. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" className="size-full object-cover" />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Photo of row ${row}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={`Cover of row ${row}`} className="mx-auto max-h-[calc(100dvh-9rem)] rounded-lg" />
      </Dialog>
    </>
  );
}
