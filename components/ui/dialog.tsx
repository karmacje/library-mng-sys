"use client";

import { type ReactNode, useId, useLayoutEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";

type Props = {
  open: boolean;
  /** Escape or the close button. The parent decides, by setting `open`. */
  onClose: () => void;
  title: string;
  /** For a large photo. */
  wide?: boolean;
  children: ReactNode;
};

/** The browser's own modal dialog: it keeps the focus inside and gives it back afterwards. */
export function Dialog({ open, ...props }: Props) {
  return open ? <OpenDialog {...props} /> : null;
}

function OpenDialog({ onClose, title, wide, children }: Omit<Props, "open">) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Before React removes it: only `close()` gives the focus back.
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return; // A file input inside also sends `cancel`.
        event.preventDefault();
        onClose();
      }}
      // A second Escape closes it without asking. In development React closes and opens it once more:
      // then it is open when this arrives.
      onClose={(event) => event.target === event.currentTarget && !event.currentTarget.open && onClose()}
      className={`m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] ${wide ? "max-w-4xl" : "max-w-lg"} overflow-y-auto rounded-2xl bg-paper p-5 text-foreground shadow-xl backdrop:bg-foreground/40`}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 id={titleId} className="min-w-0 py-2 text-lg font-semibold wrap-anywhere">
          {title}
        </h2>
        {/* Not by the second tap of a double tap on the button that opened it. */}
        <Button
          variant="plain"
          aria-label="Close"
          onClick={(event) => event.detail < 2 && onClose()}
          className="px-0!"
        >
          <Icon name="close" />
        </Button>
      </div>
      {children}
    </dialog>
  );
}
