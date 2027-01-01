"use client";

import { type ComponentProps, type MouseEvent, useRef, useState } from "react";

const VARIANTS = {
  primary: "border-green bg-green text-paper hover:bg-green-dark",
  secondary: "border-line bg-paper text-green hover:bg-tint",
  danger: "border-danger bg-danger text-paper hover:bg-danger/90",
  plain: "border-transparent text-green hover:bg-tint",
};
type Variant = keyof typeof VARIANTS;

/** For a link that looks like a button. */
export const buttonClass = (variant: Variant = "primary") =>
  "inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-4 py-2 " +
  "text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-60 " +
  VARIANTS[variant];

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
