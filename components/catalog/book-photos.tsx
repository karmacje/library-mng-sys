"use client";

import { type KeyboardEvent, useState } from "react";

import type { PhotoLinks } from "@/components/catalog/use-photos";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icons";

type Props = { paths: string[]; photos: PhotoLinks };

/** The small photo of a Book in the list, with their number if there are several. */
export function SmallPhoto({ paths, photos }: Props) {
  const path = paths.find((one) => photos.linkOf(one) !== null);
  const link = path && photos.linkOf(path);
  const look = "size-full rounded-lg border border-line";
  return (
    <div className="relative row-span-2 aspect-3/4 w-16 self-start lg:row-span-1 lg:w-12">
      {link ? (
        // A private link: Next cannot make it smaller.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={link}
          alt="Scanned cover"
          loading="lazy"
          decoding="async"
          onError={() => photos.failed(path)}
          className={`${look} object-cover`}
        />
      ) : path ? (
        <div className={`${look} bg-tint`} />
      ) : (
        <div role="img" aria-label="No photo" className={`${look} grid place-items-center bg-tint text-muted/60`}>
          <Icon name="catalog" />
        </div>
      )}
      {paths.length > 1 && (
        <span className="absolute -right-1.5 -bottom-1.5 min-w-6 rounded-full border border-line bg-paper px-1.5 py-0.5 text-center text-xs font-medium">
          {paths.length}
          <span className="sr-only"> photos</span>
        </span>
      )}
    </div>
  );
}

/** The photos of the open Book, one at a time. */
export function LargePhotos({ paths, photos }: Props) {
  const [at, setAt] = useState(0);
  const [full, setFull] = useState(false);
  const path = paths[at];
  const link = photos.linkOf(path);
  const go = (to: number) => setAt(Math.min(Math.max(to, 0), paths.length - 1));

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    go(at + step);
  }

  const look = "aspect-3/4 h-72 max-w-full rounded-xl bg-tint";
  return (
    <>
      <div role="group" aria-label="Photos" onKeyDown={onKeyDown} className="grid gap-2">
        {/* Also without a link, so that the focus stays while paging. */}
        <button
          type="button"
          aria-disabled={!link || undefined}
          onClick={() => link && setFull(true)}
          className="mx-auto block max-w-full cursor-zoom-in rounded-xl aria-disabled:cursor-default"
        >
          {link ? (
            <>
              {/* The key: never the photo before it while this one is loading. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={path}
                src={link}
                alt="Scanned cover"
                onError={() => photos.failed(path)}
                className={`${look} object-contain`}
              />
              <span className="sr-only">Show at full size</span>
            </>
          ) : (
            <span className={`${look} grid place-items-center p-4 text-center text-sm text-muted`}>
              {link === null ? "This photo cannot be shown." : "Loading the photo…"}
            </span>
          )}
        </button>
        {paths.length > 1 && (
          <div className="flex items-center justify-between gap-3">
            <Button variant="secondary" disabled={at === 0} onClick={() => go(at - 1)}>
              Previous
            </Button>
            <p aria-live="polite" className="text-sm">{`Photo ${at + 1} of ${paths.length}`}</p>
            <Button variant="secondary" disabled={at === paths.length - 1} onClick={() => go(at + 1)}>
              Next
            </Button>
          </div>
        )}
      </div>
      {/* Outside of the group: here the arrow keys move a photo that is wider than the screen. */}
      <Dialog open={full} onClose={() => setFull(false)} title="Scanned cover" wide>
        <div role="region" aria-label="Photo at full size" tabIndex={0} className="overflow-x-auto">
          {link ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={link}
              alt="Scanned cover at full size"
              onError={() => photos.failed(path)}
              className="mx-auto max-w-none rounded-lg"
            />
          ) : (
            <p className="py-10 text-center text-sm text-muted">This photo cannot be shown.</p>
          )}
        </div>
      </Dialog>
    </>
  );
}
