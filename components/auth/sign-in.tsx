"use client";

import { isAuthError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { type FormEvent, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { api } from "@/lib/api";
import { ApiError, explain, toApiError } from "@/lib/errors";
import { signIn } from "@/lib/session";

export type SignInProps = {
  open: boolean;
  onClose: () => void;
  /**
   * The owner is signed in and confirmed. Not called when the page belonged to another account or to the demo:
   * the page then starts anew for the owner.
   */
  onDone: () => void;
};

/** The sign-in form in a `Dialog`. Closing it does not stop a sign-in that is under way. */
export function SignIn({ open, onClose, onDone }: SignInProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ attempt: number; text: string } | null>(null);
  const attempt = useRef(0);

  function close() {
    attempt.current++; // An error that comes later belongs to a form that is gone.
    setFailure(null);
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const mine = ++attempt.current;
    setBusy(true);
    setFailure(null);
    try {
      const confirm = () => api("/api/taxonomy");
      if (await signIn(String(form.get("email")), String(form.get("password")), confirm)) onDone();
    } catch (error) {
      if (mine === attempt.current) setFailure({ attempt: mine, text: inWords(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={close} title="Sign in">
      <form onSubmit={submit} className="grid gap-4">
        {failure && (
          <Notice key={failure.attempt} tone="error">
            {failure.text}
          </Notice>
        )}
        <Field label="Email">
          {(props) => <input {...props} ref={focusFirst} type="email" name="email" autoComplete="email" required />}
        </Field>
        <Field label="Password">
          {(props) => <input {...props} type="password" name="password" autoComplete="current-password" required />}
        </Field>
        <Button type="submit" busy={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </Dialog>
  );
}

/** React leaves the attribute out, and the dialog would give the focus to its close button. */
const focusFirst = (input: HTMLInputElement | null) => input?.setAttribute("autofocus", "");

/** Never says whether the email exists. */
function inWords(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return explain(new ApiError(error.status ? "unreachable" : "offline"));
  if (isAuthError(error)) {
    if (error.status === 429) return "Too many tries. Wait a few minutes, then try again.";
    if (error.status === 401 || error.status === 404) return explain(new ApiError("not_configured"));
    if (error.status && error.status < 500) return "The email or password is wrong. Check both and try again.";
  }
  const reason = toApiError(error);
  if (reason.status === 401) return "Signing in did not work. Try again.";
  return explain(reason);
}
