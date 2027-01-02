"use client";

import { memo, type Ref, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";

import { focusIfLost } from "@/components/genres/focus";
import { singleTap } from "@/components/genres/single-tap";
import { CheckFirst } from "@/components/import/check-first";
import { YourChanges } from "@/components/import/your-changes";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { ErrorNotice } from "@/components/ui/notice";
import { count } from "@/lib/batch-review";
import { BOOKS_SAVED } from "@/lib/catalog-source";
import { keepImport, readImport } from "@/lib/drafts";
import { ApiError, toApiError } from "@/lib/errors";
import {
  blockLine,
  done,
  fingerprint,
  type ImportBlock,
  genresToSend,
  importBooks,
  type ImportPreview,
  needsGenre,
  previewImport,
  readFile,
  summary,
  withFixes,
} from "@/lib/import";
import { isOpen, look, NO_WORK, restWords, settle, toCases, type Work } from "@/lib/import-check";
import { useMessages } from "@/lib/messages";
import { isUnclear } from "@/lib/save";
import { useOwnerKey } from "@/lib/session";
import { useTaxonomy } from "@/lib/taxonomy";
import type { Genre } from "@/lib/types";

type Props = {
  file: File;
  /** The ID of this import. Every try sends the same one, so the books are never imported twice. */
  id: string;
  /** Opens the file picker again. */
  onChoose: () => void;
  onClose: () => void;
  /** Gets a function that says if the dialog has to stay open, because typed text would be lost. */
  stay: Ref<() => boolean>;
};

type Failure = { error: ApiError; again: () => Promise<void> };

/** One file: what is in it, what looks wrong, the genres, and **Check again** or **Import**. */
export function ImportFile({ file, id, onChoose, onClose, stay }: Props) {
  const { genres, reload: reloadGenres } = useTaxonomy();
  const { showError, showInfo } = useMessages();
  // Of the one who chose the file: never changes, also when another tab signs out.
  const [ownerKey] = useState(useOwnerKey()!);
  const top = useRef<HTMLParagraphElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const source = useRef<{ data: Blob; hash: string | null }>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  /** What was fine at the last check, and is not shown. */
  const [hidden, setHidden] = useState<string[]>([]);
  const [work, setWork] = useState(NO_WORK);
  /** The genres that the owner has chosen, by block. They survive a check. */
  const [homes, setHomes] = useState<Record<number, string>>({});
  /** The work on this file from another time was found. */
  const [restored, setRestored] = useState(false);
  const [notRead, setNotRead] = useState<ApiError | null>(null);
  const [tried, setTried] = useState(false);
  const [running, setRunning] = useState<"check" | "import" | null>(null);
  const [failed, setFailed] = useState<Failure | null>(null);
  /** The books may be in the Catalog already, in the genres that were sent. */
  const [unclear, setUnclear] = useState(false);
  /** The same for a second try, which was prepared before the first one failed. */
  const maybeSaved = useRef(false);

  /** Asks what an import with these fixes would do, and shows it. */
  const check = useCallback(async (next: Work, signal: AbortSignal) => {
    const answer = await previewImport(withFixes(source.current!.data, next.fixes), signal);
    signal.throwIfAborted();
    setNotRead(null);
    setPreview(answer);
    setHidden(next.fine);
    setWork(next);
  }, []);

  const read = useCallback(
    async (signal: AbortSignal) => {
      try {
        if (!source.current) {
          const data = await readFile(file);
          source.current = { data, hash: await fingerprint(data) };
        }
        const { hash } = source.current;
        const kept = hash ? readImport(ownerKey, hash) : null;
        setRestored(!!kept);
        await check(
          kept ? { ...NO_WORK, fixes: kept.fixes, typed: kept.typed ?? [], fine: kept.fine } : NO_WORK,
          signal,
        );
        setHomes(kept?.homes ?? {});
      } catch (reason) {
        if (signal.aborted) return;
        setNotRead(toApiError(reason));
        throw reason;
      }
    },
    [file, ownerKey, check],
  );
  const closing = useRef<AbortController>(null);
  useEffect(() => {
    const stop = (closing.current = new AbortController());
    top.current!.focus(); // The button that chose the file is gone.
    read(stop.signal).catch(() => {}); // It is in `notRead`.
    return () => stop.abort();
  }, [read]);

  useEffect(() => {
    const hash = source.current?.hash;
    if (!preview || !hash) return;
    const { fixes, typed, fine } = settle(work);
    keepImport(ownerKey, { file: hash, fixes, typed, fine, homes });
  }, [ownerKey, preview, work, homes]);

  // **Show them again** is gone then.
  useEffect(() => {
    if (!hidden.length) focusIfLost("check-first");
  }, [hidden]);

  /** Text that was typed but not used yet would be lost without a word. */
  const [unfinished, setUnfinished] = useState("");
  function isUnfinished() {
    const form = top.current!.closest("dialog")!.querySelector<HTMLFormElement>("form[data-unfinished]");
    setUnfinished(form?.dataset.unfinished ?? "");
    if (!form) return false;
    form.closest("details")!.open = true;
    form.querySelector("input")!.focus();
    return true;
  }
  // The second try closes the dialog.
  useImperativeHandle(stay, () => () => !unfinished && isUnfinished());

  const places = new Set(genres?.flatMap(({ subgenres }) => subgenres.map((place) => place.id)));
  /** A genre that was deleted in the meantime counts as not chosen. */
  const chosen = (preview?.blocks ?? []).map(({ subgenre_id }, i) => {
    const home = homes[i] ?? subgenre_id;
    return home && places.has(home) ? home : null;
  });
  // **Try again** repeats what was sent before, so it goes away when something is changed.
  const choose = useCallback((i: number, home: string) => {
    setFailed(null);
    setHomes((now) => ({ ...now, [i]: home }));
  }, []);
  function edit(next: Work) {
    setFailed(null);
    setWork(next);
  }
  const sum = (key: "new" | "problems") => preview?.blocks.reduce((all, block) => all + block[key], 0) ?? 0;
  const fresh = sum("new");
  /** What looks wrong, as the last check found it. */
  const cases = useMemo(() => toCases(preview?.issues ?? [], hidden), [preview, hidden]);
  const fine = (preview?.issues.length ?? 0) - cases.length;
  const seen = useMemo(() => look(cases, work), [cases, work]);
  const changed = Object.keys(seen.changes).length + work.undone.length;
  const decided = Object.keys(work.fixes).length;
  const locked = !!running || unclear;

  /** Throws an ApiError that this dialog shows. When it is closed by then, the page shows the end of it. */
  async function send(body: Blob, sent: string[], before: boolean): Promise<void> {
    const closed = closing.current!.signal;
    try {
      const result = await importBooks(body, id, sent);
      if (!closed.aborted) onClose();
      showInfo(done(result));
      window.dispatchEvent(new Event(BOOKS_SAVED));
    } catch (reason) {
      const open = isUnclear(reason, before);
      // The Catalog behind this dialog may be out of date.
      if (open) window.dispatchEvent(new Event(BOOKS_SAVED));
      if (closed.aborted) return showError(reason, () => send(body, sent, open));
      setUnclear(open);
      maybeSaved.current = open;
      const error = toApiError(reason);
      if (error.code !== "not_found") throw error;
      await reloadGenres();
      throw new ApiError("invalid_input", "A genre was deleted in the meantime.");
    }
  }

  async function run(what: "check" | "import", again: () => Promise<void>) {
    setRunning(what);
    try {
      await again();
      setFailed(null);
    } catch (reason) {
      if (closing.current!.signal.aborted) return;
      setFailed({ error: toApiError(reason), again: () => run(what, again) });
      throw reason;
    } finally {
      setRunning(null);
    }
  }

  function press(what: "check" | "import", again: () => Promise<void>) {
    setFailed(null);
    return run(what, again).catch(() => {}); // It is in `failed`.
  }

  function start() {
    if (isUnfinished()) return;
    setTried(true);
    const [any = null] = places;
    const sent = genresToSend(preview!.blocks, chosen, any);
    const missing = sent.findIndex((genre, i) => !genre && needsGenre(preview!.blocks[i]));
    if (missing >= 0) return list.current!.querySelector<HTMLElement>(`[data-list="${missing}"] select`)!.focus();
    return press("import", () =>
      send(withFixes(source.current!.data, work.fixes), sent as string[], maybeSaved.current),
    );
  }

  async function checkAgain() {
    await check(settle(work), closing.current!.signal);
    setRestored(false);
    top.current!.closest("dialog")!.scrollTo(0, 0); // To the new numbers.
  }

  async function startOver() {
    await check(NO_WORK, closing.current!.signal);
    setHomes({});
    setRestored(false);
    top.current!.focus(); // The button is gone.
  }

  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] gap-4"
      onClickCapture={() => setUnfinished("")}
      onInput={() => setUnfinished("")}
    >
      <p ref={top} tabIndex={-1} className="text-sm wrap-anywhere text-muted">
        {file.name}
      </p>
      {notRead ? (
        <ErrorNotice key={notRead.code} error={notRead} onAction={() => read(closing.current!.signal)} />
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
      {fresh > 0 && running !== "import" && !unclear && <p className="text-sm text-muted">Nothing is saved yet.</p>}
      {(notRead ? restored && notRead.code === "invalid_input" : preview && (restored || decided > 0)) && (
        <StartOver
          words={
            restored
              ? "What you did with this file last time is back."
              : `You have made a choice for ${count(decided, "row")} so far.`
          }
          locked={locked}
          onPress={() => press("check", startOver)}
        />
      )}
      {preview?.tabs.map(({ tab, reason }, i) => (
        <p key={i} className="rounded-2xl border border-warn/30 bg-warn-bg px-4 py-3 text-sm wrap-anywhere text-warn">
          <span className="font-medium">{`Tab ${tab.trim()}:`}</span> {reason}
        </p>
      ))}
      {preview && cases.length > 0 && (
        <CheckFirst cases={cases} seen={seen} blocks={preview.blocks} work={work} locked={locked} onChange={edit} />
      )}
      {!!preview?.changed.length && (
        <YourChanges
          rows={preview.changed}
          {...{ seen, work, locked }}
          blocks={preview.blocks}
          onChange={edit}
        />
      )}
      {fine > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
          <p>{`You kept ${count(fine, "case")} as in the file.`}</p>
          <Button
            variant="secondary"
            disabled={locked}
            onClick={(event) =>
              singleTap(event, () => {
                edit({ ...work, fine: work.fine.filter((id) => !hidden.includes(id)) });
                setHidden([]);
              })
            }
          >
            Show them again
          </Button>
        </div>
      )}
      {!!preview?.no_publisher && (
        <p className="text-sm text-muted">
          {`${count(preview.no_publisher, "row")} without a publisher. That is fine: the books are imported without one.`}
        </p>
      )}
      {preview && fresh > 0 && (
        <div ref={list}>
          <Lists {...{ genres, chosen, tried, locked }} blocks={preview.blocks} onChoose={choose} />
        </div>
      )}
      {(notRead || preview) && (
        // Stays in view: on a phone the lists are several screens long.
        <div className="sticky -bottom-5 -mx-5 -mb-5 grid gap-3 border-t border-line bg-paper px-5 py-3">
          {unfinished && (
            <p role="alert" className="text-sm font-medium text-danger">
              {unfinished}
            </p>
          )}
          {failed && <ErrorNotice error={failed.error} onAction={failed.again} />}
          {unclear && !running && (
            <p className="text-sm">
              The books may be imported already. Trying again never imports them twice. Until then nothing can be
              changed.
            </p>
          )}
          {isOpen(work) ? (
            <>
              <p className="text-sm">{`You have changed ${count(changed, "row")}. Check again to see the result.`}</p>
              <Button
                busy={!!running}
                onClick={(event) => singleTap(event, () => isUnfinished() || press("check", checkAgain))}
              >
                {running ? "Checking…" : "Check again"}
              </Button>
            </>
          ) : fresh > 0 ? (
            <>
              {!unclear && (
                <p className="text-sm empty:hidden">{restWords(cases, seen.done, sum("problems")).join(" ")}</p>
              )}
              <Button busy={!!running} onClick={(event) => singleTap(event, start)}>
                {running === "import" ? "Importing…" : running ? "Checking…" : `Import ${count(fresh, "book")}`}
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => isUnfinished() || onChoose()}>
              Choose another file
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Asks for a second press: it can be the work of an hour. */
function StartOver({ words, locked, onPress }: { words: string; locked: boolean; onPress: () => unknown }) {
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (wasAsking.current !== asking) box.current!.querySelector("button")?.focus();
    wasAsking.current = asking;
  }, [asking]);
  return (
    <div ref={box} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-tint px-4 py-2 text-sm">
      <p className="min-w-0 flex-1 basis-56 py-1">
        {asking ? "Forget everything you did with this file? This cannot be undone." : words}
      </p>
      <div className="flex flex-wrap gap-2">
        {asking ? (
          <>
            <Button variant="secondary" onClick={(event) => singleTap(event, () => setAsking(false))}>
              Cancel
            </Button>
            <Button variant="danger" disabled={locked} onClick={(event) => singleTap(event, onPress)}>
              Forget it
            </Button>
          </>
        ) : (
          <Button variant="secondary" disabled={locked} onClick={(event) => singleTap(event, () => setAsking(true))}>
            Start over
          </Button>
        )}
      </div>
    </div>
  );
}

type ListsProps = {
  blocks: ImportBlock[];
  genres: Genre[] | null;
  chosen: (string | null)[];
  tried: boolean;
  locked: boolean;
  onChoose: (i: number, home: string) => void;
};

const Lists = ({ blocks, genres, chosen, tried, locked, onChoose }: ListsProps) => (
  <div className="grid gap-3">
    {blocks.map((block, i) => (
      <Block
        key={i}
        i={i}
        block={block}
        first={block.tab !== blocks[i - 1]?.tab}
        genres={genres}
        value={chosen[i]}
        disabled={locked}
        error={tried && !chosen[i] ? "Choose a genre." : undefined}
        onChoose={onChoose}
      />
    ))}
  </div>
);

type BlockProps = {
  i: number;
  block: ImportBlock;
  /** The first list of its tab, which then has the name of the tab above it. */
  first: boolean;
  genres: Genre[] | null;
  value: string | null;
  disabled: boolean;
  error?: string;
  onChoose: (i: number, home: string) => void;
};

/** Not drawn again for every press above it: all lists together have thousands of genres to choose from. */
const Block = memo(function Block({ i, block, first, genres, value, disabled, error, onChoose }: BlockProps) {
  const id = useId();
  return (
    <>
      {first && <h3 className="mt-2 text-sm font-semibold wrap-anywhere text-muted">{`Tab: ${block.tab.trim()}`}</h3>}
      <div role="group" aria-labelledby={id} data-list={i} className="grid gap-2 rounded-2xl border border-line p-3">
        <div>
          <p id={id} className="font-medium wrap-anywhere">
            {block.heading}
          </p>
          <p className="text-sm text-muted">{blockLine(block)}</p>
        </div>
        {needsGenre(block) && (
          <Field label="Genre" error={error}>
            {(props) => (
              <select
                {...props}
                // Not behind the button at the bottom when it gets the focus.
                className={`${props.className} scroll-mb-40`}
                disabled={disabled}
                value={value ?? ""}
                onChange={(event) => onChoose(i, event.target.value)}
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
        )}
      </div>
    </>
  );
});
