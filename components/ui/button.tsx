"use client";

import { type ComponentProps, type MouseEvent, useRef, useState } from "react";

import { buttonClass, type Variant } from "@/components/ui/button-class";

type Props = Omit<ComponentProps<"button">, "onClick"> & {
  variant?: Variant;
  /** May return a promise: until it ends the button is disabled, so a double tap does nothing twice. */
  onClick?: (event: MouseEvent<HTMLButtonElement>) => unknown;
  /** Disabled from outside, such as while a form is being sent. */
  busy?: boolean;
};

/** Uses `aria-disabled`, so that a button which disables itself keeps the focus. */
export function Button({ variant, onClick, busy = false, disabled = false, className = "", ...props }: Props) {
  const running = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const off = busy || disabled || waiting;

  async function click(event: MouseEvent<HTMLButtonElement>) {
    if (off || running.current) return event.preventDefault();
    running.current = true;
    try {
      const result = onClick?.(event);
      if (result instanceof Promise) {
        setWaiting(true);
        await result;
      }
    } finally {
      running.current = false;
      setWaiting(false);
    }
  }

  return (
    <button
      type="button"
      {...props}
      aria-disabled={off || undefined}
      onClick={click}
      className={`${buttonClass(variant)} ${className}`}
    />
  );
}
