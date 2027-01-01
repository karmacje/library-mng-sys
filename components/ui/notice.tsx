"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { SignIn } from "@/components/auth/sign-in";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { type ApiError, BUTTONS, explain, toApiError } from "@/lib/errors";
import { useMode } from "@/lib/session";

const TONES = {
  info: { role: "status", icon: "check", look: "border-green/30 bg-tint text-green-dark" },
  warn: { role: "status", icon: "warning", look: "border-warn/30 bg-warn-bg text-warn" },
  error: { role: "alert", icon: "warning", look: "border-danger/30 bg-danger-bg text-danger" },
} as const;

type NoticeProps = {
  tone?: keyof typeof TONES;
  children: ReactNode;
  /** A `Button`, under or beside the words. */
  button?: ReactNode;
  /** Shows a close button. A notice never disappears by itself. */
  onClose?: () => void;
};

export function Notice({ tone = "info", children, button, onClose }: NoticeProps) {
  const { role, icon, look } = TONES[tone];
  return (
    <div role={role} className={`flex items-start gap-3 rounded-2xl border p-2 pl-4 text-sm ${look}`}>
      <Icon name={icon} className="my-3 size-5" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-48 py-3 wrap-anywhere">{children}</div>
        {button}
      </div>
      {onClose && (
        <Button variant="plain" aria-label="Close message" onClick={onClose} className="px-0! text-inherit!">
          <Icon name="close" />
        </Button>
      )}
    </div>
  );
}

type ErrorNoticeProps = {
  error: ApiError;
  /** What the button does, and what follows a countdown. Without it, there is only **Sign in**. */
  onAction?: () => unknown;
  /** Called when the notice is closed, and when `onAction` worked. */
  onClose?: () => void;
};

/** An error in words, with the button of its code. Use `key` when one error replaces another. */
export function ErrorNotice({ error: first, onAction, onClose }: ErrorNoticeProps) {
  const mode = useMode();
  const batchKept = usePathname() === "/scan";
  const [{ error, attempt }, setShown] = useState({ error: first, attempt: 1 });
  const [signingIn, setSigningIn] = useState(false);

  async function act() {
    try {
      await onAction?.();
    } catch (reason) {
      return setShown({ error: toApiError(reason), attempt: attempt + 1 });
    }
    onClose?.();
  }

  const label = BUTTONS[error.action];
  const signIn = error.action === "sign_in";
  const continues = error.action === "wait" && !!onAction;
  return (
    <>
      <Notice
        tone="error"
        onClose={onClose}
        button={
          label &&
          (signIn || onAction) && (
            <Button variant="secondary" onClick={signIn ? () => setSigningIn(true) : act}>
              {label}
            </Button>
          )
        }
      >
        {/* A new key makes the same words be announced again after a second failure. */}
        <span key={attempt}>{explain(error, { mode, batchKept, continues })}</span>
        {continues && <Countdown key={`wait ${attempt}`} seconds={error.retryAfter ?? 60} onEnd={act} />}
      </Notice>
      <SignIn
        open={signingIn}
        onClose={() => setSigningIn(false)}
        onDone={() => {
          setSigningIn(false);
          void act();
        }}
      />
    </>
  );
}

/** Not announced: a screen reader would read every second. */
function Countdown({ seconds, onEnd }: { seconds: number; onEnd: () => unknown }) {
  const [left, setLeft] = useState(seconds);
  const end = useEffectEvent(onEnd);
  useEffect(() => {
    // By the clock, because a browser slows down timers of a page in the background.
    const until = Date.now() + seconds * 1000;
    const timer = setInterval(() => {
      const now = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(now);
      if (now > 0) return;
      clearInterval(timer);
      end();
    }, 250);
    return () => clearInterval(timer);
  }, [seconds]);
  return <span aria-hidden>{` ${left} s`}</span>;
}
