"use client";

import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

import { ErrorNotice, Notice } from "@/components/ui/notice";
import { type ApiError, toApiError } from "@/lib/errors";

type Message = { id: number } & ({ text: string } | { error: ApiError; onAction?: () => unknown });

type MessagesContext = {
  message: Message | null;
  /** Removes the message with this ID, if it is still the one on the screen. */
  close: (id: number) => void;
  /**
   * Shows an error at the top of the page until it is closed or its button works.
   * `onAction` is what **Try again**, **Refresh** or a finished sign-in does. It may return a promise.
   * If it throws, the new error is shown instead. Never changes between renders.
   */
  showError: (error: unknown, onAction?: () => unknown) => void;
  /** Good news, such as "12 books added". Stays until it is closed, replaced, or the page changes. */
  showInfo: (text: string) => void;
};

const Context = createContext<MessagesContext | null>(null);
let count = 0;

export function useMessages(): MessagesContext {
  const value = useContext(Context);
  if (!value) throw new Error("useMessages is used outside of MessagesProvider");
  return value;
}

/** One message at a time: a newer one replaces the older one. */
export function MessagesProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<Message | null>(null);
  const path = usePathname();
  const [shownOn, setShownOn] = useState(path);
  if (path !== shownOn) {
    setShownOn(path);
    if (message && "text" in message) setMessage(null);
  }

  const showError = useCallback(
    (error: unknown, onAction?: () => unknown) =>
      setMessage({ id: ++count, error: toApiError(error), onAction }),
    [],
  );
  const showInfo = useCallback((text: string) => setMessage({ id: ++count, text }), []);
  const close = useCallback((id: number) => setMessage((now) => (now?.id === id ? null : now)), []);
  const value = useMemo(() => ({ message, close, showError, showInfo }), [message, close, showError, showInfo]);
  return <Context value={value}>{children}</Context>;
}

/** Where the message appears. Stays in view on a long page. */
export function Messages() {
  const { message, close } = useMessages();
  if (!message) return null;
  const { id } = message;
  return (
    <div className="sticky top-4 z-10 mb-4">
      {"text" in message ? (
        <Notice key={id} onClose={() => close(id)}>
          {message.text}
        </Notice>
      ) : (
        <ErrorNotice key={id} error={message.error} onAction={message.onAction} onClose={() => close(id)} />
      )}
    </div>
  );
}
