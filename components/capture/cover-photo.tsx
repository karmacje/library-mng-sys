"use client";

import { useEffect, useState } from "react";

import { useBatch } from "@/lib/use-batch";

/** The stored photo of a cover. Fills the width and keeps its own shape inside. */
export function CoverPhoto({ coverId, alt }: { coverId: string; alt: string }) {
  const { getPhoto } = useBatch();
  const [shown, setShown] = useState<{ coverId: string; url: string | null }>();

  useEffect(() => {
    let url: string | null = null;
    let gone = false;
    getPhoto(coverId)
      .catch(() => undefined)
      .then((photo) => {
        if (gone) return;
        url = photo ? URL.createObjectURL(photo) : null;
        setShown({ coverId, url });
      });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [coverId, getPhoto]);

  const look = "aspect-3/4 w-full rounded-xl bg-tint";
  const { url } = shown?.coverId === coverId ? shown : {};
  if (!url) {
    return (
      <div className={`${look} grid place-items-center p-2 text-center text-sm text-muted`}>
        {url === null && "The photo is missing. Retake it."}
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- a photo from this browser's storage
  return <img src={url} alt={alt} decoding="async" className={`${look} object-contain`} />;
}
