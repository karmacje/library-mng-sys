"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { ErrorNotice } from "@/components/ui/notice";
import { BOOKS_SAVED } from "@/lib/catalog-source";
import { ApiError, toApiError } from "@/lib/errors";
import {
  blockLine,
  done,
  importBooks,
  type ImportBlock,
  type ImportPreview,
  type ImportProblem,
  previewImport,
  readFile,
  summary,
} from "@/lib/import";
import { useMessages } from "@/lib/messages";
import { isUnclear } from "@/lib/save";
import { useTaxonomy } from "@/lib/taxonomy";
import type { Genre } from "@/lib/types";

type Props = {
  file: File;
  /** The ID of this import. Every try sends the same one, so the books are never imported twice. */
  id: string;
  /** Opens the file picker again. */
  onChoose: () => void;
  onClose: () => void;
};

/** The preview of one file, and **Import**. */
export function ImportDialog({ file, id, onChoose, onClose }: Props) {
  const { genres, reload: reloadGenres } = useTaxonomy();
  const { showError, showInfo } = useMessages();
  const list = useRef<HTMLDivElement>(null);
  const data = useRef<Blob>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [homes, setHomes] = useState<(string | null)[]>([]);
  const [notRead, setNotRead] = useState<ApiError | null>(null);
  const [tried, setTried] = useState(false);
  const [importing, setImporting] = useState(false);
  const [failed, setFailed] = useState<ApiError | null>(null);
  /** The books may be in the Catalog already, in the genres that were sent. */
  const [unclear, setUnclear] = useState(false);

  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        data.current ??= await readFile(file);
        const answer = await previewImport(data.current, signal);
        if (signal.aborted) return;
        setPreview(answer);
        setHomes(answer.blocks.map(({ subgenre_id }) => subgenre_id));
      } catch (reason) {
        if (signal.aborted) return;
        setNotRead(toApiError(reason));
        throw reason;
      }
    },
    [file],
  );
  const closing = useRef<AbortController>(null);
  useEffect(() => {
    const stop = (closing.current = new AbortController());
    read(stop.signal).catch(() => {}); // It is in `notRead`.
    return () => stop.abort();
  }, [read]);

  const places = new Set(genres?.flatMap(({ subgenres }) => subgenres.map((place) => place.id)));
  /** A genre that was deleted in the meantime counts as not chosen. */
  const chosen = homes.map((home) => (home && places.has(home) ? home : null));
  const fresh = preview?.blocks.reduce((sum, block) => sum + block.new, 0) ?? 0;

  /** Throws an ApiError that this dialog shows. When it is closed by then, the page shows the end of it. */
  async function send(sent: string[], before: boolean): Promise<void> {
    const closed = closing.current!.signal;
    try {
      const result = await importBooks(data.current!, id, sent);
      if (!closed.aborted) onClose();
      showInfo(done(result));
      window.dispatchEvent(new Event(BOOKS_SAVED));
    } catch (reason) {
      const open = isUnclear(reason, before);
      // The Catalog behind this dialog may be out of date.
      if (open) window.dispatchEvent(new Event(BOOKS_SAVED));
      if (closed.aborted) return showError(reason, () => send(sent, open));
      setUnclear(open);
      const error = toApiError(reason);
      if (error.code !== "not_found") throw error;
      await reloadGenres();
      throw new ApiError("invalid_input", "A genre was deleted in the meantime.");
    }
  }

  async function start() {
    setTried(true);
    const missing = chosen.indexOf(null);
    if (missing >= 0) return list.current!.querySelectorAll("select")[missing].focus();
    setImporting(true);
    try {
      await send(chosen as string[], unclear);
    } catch (reason) {
      setFailed(toApiError(reason));
      throw reason;
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Import books">
      <div className="grid gap-4">
        <p className="text-sm wrap-anywhere text-muted">{file.name}</p>
        {notRead ? (
          <ErrorNotice
            key={notRead.code}
            error={notRead}
            onAction={async () => {
              await read(closing.current!.signal);
              setNotRead(null);
            }}
          />
        ) : (
          <div role="status" className="grid gap-1">
            {preview ? (
              summary(preview).map((line, i) => (
                <p key={line} className={i ? "text-sm" : "font-medium"}>
                  {line}
                </p>
              ))
            ) : (
              <p>Reading the file… Nothing is saved yet.</p>
            )}
          </div>
        )}
        {fresh > 0 && !importing && !unclear && <p className="text-sm text-muted">Nothing is saved yet.</p>}
        {preview && !!preview.problems.length && <Problems problems={preview.problems} blocks={preview.blocks} />}
        {preview && fresh > 0 && (
          <div ref={list} className="grid gap-3">
            {preview.blocks.map((block, i) => (
              <Block
                key={i}
                block={block}
                first={block.tab !== preview.blocks[i - 1]?.tab}
                genres={genres}
                value={chosen[i]}
                disabled={importing || unclear}
                error={tried && !chosen[i] ? "Choose a genre." : undefined}
                onChange={(home) => setHomes(homes.map((old, j) => (i === j ? home : old)))}
              />
            ))}
          </div>
        )}
        {(notRead || preview) && (
          // Stays in view: on a phone the lists are several screens long.
          <div className="sticky -bottom-5 -mx-5 -mb-5 grid gap-3 border-t border-line bg-paper px-5 py-3">
            {failed && <ErrorNotice error={failed} onAction={start} />}
            {unclear && !importing && (
              <p className="text-sm">
                The books may be imported already. Trying again never imports them twice. Until then the genres cannot be
                changed.
              </p>
            )}
            {fresh > 0 ? (
              <Button
                busy={importing}
                onClick={() => {
                  setFailed(null);
                  start().catch(() => {}); // It is in `failed`.
                }}
              >
                {importing ? "Importing…" : `Import ${fresh.toLocaleString("en")} ${fresh === 1 ? "book" : "books"}`}
              </Button>
            ) : (
              <Button variant="secondary" onClick={onChoose}>
                Choose another file
              </Button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

type BlockProps = {
  block: ImportBlock;
  /** The first list of its tab, which then has the name of the tab above it. */
  first: boolean;
  genres: Genre[] | null;
  value: string | null;
  disabled: boolean;
  error?: string;
  onChange: (home: string) => void;
};

function Block({ block, first, genres, value, disabled, error, onChange }: BlockProps) {
  const id = useId();
  return (
    <>
      {first && <h3 className="mt-2 text-sm font-semibold wrap-anywhere text-muted">{`Tab: ${block.tab.trim()}`}</h3>}
      <div role="group" aria-labelledby={id} className="grid gap-2 rounded-2xl border border-line p-3">
        <div>
          <p id={id} className="font-medium wrap-anywhere">
            {block.heading}
          </p>
          <p className="text-sm text-muted">{blockLine(block)}</p>
        </div>
        <Field label="Genre" error={error}>
          {(props) => (
            <select
              {...props}
              // Not behind the button at the bottom when it gets the focus.
              className={`${props.className} scroll-mb-40`}
              disabled={disabled}
              value={value ?? ""}
              onChange={(event) => onChange(event.target.value)}
            >
              {!value && <option value="">Choose a genre</option>}
              {genres?.flatMap((genre) =>
                genre.subgenres.map((place) => (
                  <option key={place.id} value={place.id}>{`${genre.name}: ${place.name}`}</option>
                )),
              )}
            </select>
          )}
        </Field>
      </div>
    </>
  );
}

function Problems({ problems, blocks }: { problems: ImportProblem[]; blocks: ImportBlock[] }) {
  const rows = blocks.reduce((sum, block) => sum + block.problems, 0);
  const more = rows - problems.filter(({ row }) => row !== null).length;
  return (
    <details className="rounded-2xl border border-warn/30 bg-warn-bg px-4 py-1 text-sm text-warn">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">What cannot be imported</summary>
      <ul className="grid gap-2 pb-3">
        {problems.map(({ tab, heading, row, reason }, i) => (
          <li key={i} className="wrap-anywhere">
            <span className="font-medium">
              {[`Tab ${tab.trim()}`, heading, row && `row ${row.toLocaleString("en")}`].filter(Boolean).join(", ")}
            </span>
            : {reason}
          </li>
        ))}
        {more > 0 && <li>{`And ${more.toLocaleString("en")} more rows.`}</li>}
      </ul>
    </details>
  );
}
