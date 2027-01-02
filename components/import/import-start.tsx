"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { focusIfLost } from "@/components/genres/focus";
import { singleTap } from "@/components/genres/single-tap";
import { Button } from "@/components/ui/button";
import { ErrorNotice, Notice } from "@/components/ui/notice";
import { count } from "@/lib/batch-review";
import { BOOKS_SAVED } from "@/lib/catalog-source";
import { type ApiError, toApiError } from "@/lib/errors";
import { type EarlierImport, earlierImports, going, removalWords, removed, removeImport, size } from "@/lib/import";
import { useMessages } from "@/lib/messages";
import { isUnclear } from "@/lib/save";

const CHOOSE = "import-choose";
const removeId = (id: string) => `import-remove-${id}`;
const when = ({ created_at }: EarlierImport) =>
  new Date(created_at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });

/** **Choose Excel file**, and the earlier imports with **Remove**. */
export function ImportStart({ onChoose }: { onChoose: () => void }) {
  const [items, setItems] = useState<EarlierImport[]>([]);
  const [notLoaded, setNotLoaded] = useState<ApiError | null>(null);
  const [asked, setAsked] = useState<EarlierImport | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const answer = await earlierImports(signal);
      if (!signal.aborted) setItems(answer);
    } catch (reason) {
      if (signal.aborted) return;
      setNotLoaded(toApiError(reason));
      throw reason;
    }
  }, []);
  const closing = useRef<AbortController>(null);
  useEffect(() => {
    const stop = (closing.current = new AbortController());
    load(stop.signal).catch(() => {}); // It is in `notLoaded`.
    return () => stop.abort();
  }, [load]);

  const last = useRef("");
  useEffect(() => {
    if (!asked && last.current) focusIfLost(removeId(last.current), CHOOSE);
  }, [asked]);

  function ask(item: EarlierImport) {
    last.current = item.id;
    setMessage("");
    setAsked(item);
  }

  if (asked) {
    return (
      <Question
        item={asked}
        onCancel={(stale) => {
          setAsked(null);
          if (stale) load(closing.current!.signal).catch(() => {});
        }}
        onRemoved={(text) => {
          setItems(items.filter(({ id }) => id !== asked.id));
          setMessage(text);
          setAsked(null);
        }}
      />
    );
  }
  return (
    <div className="grid gap-4">
      {message && <Notice>{message}</Notice>}
      <p className="text-sm text-muted">You see what is in the file first. Nothing is saved before you say so.</p>
      <Button id={CHOOSE} onClick={onChoose}>
        Choose Excel file
      </Button>
      {notLoaded && (
        <div className="grid gap-2">
          <p className="text-sm">The earlier imports could not be loaded. You can still import a file.</p>
          <ErrorNotice
            key={notLoaded.code}
            error={notLoaded}
            onAction={async () => {
              await load(closing.current!.signal);
              setNotLoaded(null);
            }}
          />
        </div>
      )}
      {items.length > 0 && (
        <section aria-labelledby="earlier-imports" className="grid gap-2">
          <h3 id="earlier-imports" className="mt-2 font-semibold">
            Earlier imports
          </h3>
          <ul className="grid gap-2">
            {items.map((item) => (
              <li
                key={item.id}
                className={
                  "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl border border-line " +
                  "py-2 pr-2 pl-4"
                }
              >
                <div className="min-w-0 py-1">
                  <p className="font-medium">{when(item)}</p>
                  <p className="text-sm text-muted">{size(item)}</p>
                </div>
                <Button
                  id={removeId(item.id)}
                  variant="secondary"
                  aria-label={`Remove the import of ${when(item)}`}
                  onClick={() => ask(item)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

type QuestionProps = {
  item: EarlierImport;
  /** `stale`: a try has failed, so the import may be gone. */
  onCancel: (stale: boolean) => void;
  onRemoved: (message: string) => void;
};

/** Says what goes and what stays, and asks for a second press. */
function Question({ item, onCancel, onRemoved }: QuestionProps) {
  const { showError, showInfo } = useMessages();
  const heading = useRef<HTMLHeadingElement>(null);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const [removing, setRemoving] = useState(false);
  const [first, ...rest] = removalWords(item);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    heading.current!.focus();
    return () => void (closed.current = true);
  }, []);

  function end(message: string) {
    if (closed.current) showInfo(message);
    else onRemoved(message);
    window.dispatchEvent(new Event(BOOKS_SAVED));
  }

  /** Throws an ApiError that this view shows. When it is closed by then, the page shows the end of it. */
  async function remove() {
    setRemoving(true);
    try {
      end(removed(await removeImport(item.id)));
    } catch (reason) {
      const error = toApiError(reason);
      if (error.code === "not_found") return end("This import is not there any more.");
      // The Catalog behind this dialog may be out of date.
      if (isUnclear(reason, false)) window.dispatchEvent(new Event(BOOKS_SAVED));
      if (closed.current) return showError(error, remove);
      setFailed(error);
      throw error;
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="grid gap-4">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        {`Remove the import of ${when(item)}?`}
      </h3>
      <p>{first}</p>
      {item.later && (
        <Notice tone="warn">
          You imported another file after this one. Books that are in both files are removed too. Import the other file
          again afterwards to bring them back.
        </Notice>
      )}
      <ul className="grid list-disc gap-1 pl-5 text-sm">
        {rest.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {failed && (
        <div className="grid gap-2">
          <ErrorNotice error={failed} onAction={remove} />
          <p className="text-sm">The books may be removed already. Trying again is safe.</p>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={removing} onClick={() => onCancel(!!failed)}>
          Cancel
        </Button>
        <Button
          variant="danger"
          busy={removing}
          onClick={(event) =>
            singleTap(event, () => {
              setFailed(null);
              return remove().catch(() => {}); // It is in `failed`.
            })
          }
        >
          {removing ? "Removing…" : removeLabel(item)}
        </Button>
      </div>
    </div>
  );
}

const removeLabel = (item: EarlierImport) =>
  going(item) ? `Remove ${count(going(item), "book")}` : "Remove the import";
