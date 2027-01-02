"use client";

import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { readCover, sortBook } from "@/components/review/ai";
import { COLUMNS, ReviewRow } from "@/components/review/review-row";
import { type Running, runAlone, useRunning } from "@/components/review/running";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";
import type { Row } from "@/lib/batch";
import { blockers, count, duplicates, needsCheck, type ReviewAction, savedWords, toSave } from "@/lib/batch-review";
import { BOOKS_SAVED } from "@/lib/catalog-source";
import { saveDemoRows } from "@/lib/demo-catalog";
import { deletePhotos } from "@/lib/drafts";
import { ApiError, explain, toApiError } from "@/lib/errors";
import { prepare } from "@/lib/images";
import { useMessages } from "@/lib/messages";
import { uploadPhotos } from "@/lib/photos";
import { isUnclear, saveRows } from "@/lib/save";
import { useMode, useOwnerKey } from "@/lib/session";
import { useTaxonomy } from "@/lib/taxonomy";
import type { ExtractItem, Genre, SaveDuplicate, SaveResult } from "@/lib/types";
import { useBatch } from "@/lib/use-batch";

const subgenresOf = (genres: Genre[]) => genres.flatMap((genre) => genre.subgenres.map((one) => one.id));

/** The review table and **Save**, from the end of a scan until the batch is saved or discarded. */
export function Review() {
  const { phase, id } = useBatch().state.current;
  return phase === "review" || phase === "saving" ? <ReviewTable key={id} /> : null;
}

function ReviewTable() {
  const { state, dispatch, stored, getPhoto, putPhoto, clear } = useBatch();
  const { id: batchId, rows, phase } = state.current;
  const { genres, reload } = useTaxonomy();
  const { showError, showInfo } = useMessages();
  const ownerKey = useOwnerKey();
  const mode = useMode();

  const running = useRunning(batchId);
  const saving = phase === "saving";
  /** What to read out, when something has ended. */
  const [done, setDone] = useState("");
  const [removed, setRemoved] = useState<{ row: Row; index: number } | null>(null);
  const [problem, setProblem] = useState<string[] | null>(null);
  const [unclear, setUnclear] = useState<ApiError | null>(null);
  const [asking, setAsking] = useState(false);
  /** In demo: **Re-sort** or **Retake**, until the user agrees to use one of the two tries. */
  const [trying, setTrying] = useState<{ title: string; start: () => unknown; since: number } | null>(null);

  const twins = duplicates(rows);
  const rowsNow = () => dispatch({ type: "review/look" }).current.rows;

  // ---- Moving to a row ----

  const places = useRef(new Map<string, HTMLDivElement>());
  const [target, setTarget] = useState<{ id: string } | null>(null);
  useEffect(() => {
    const place = target && places.current.get(target.id);
    place?.focus({ preventScroll: true });
    place?.scrollIntoView({ block: "start" });
  }, [target]);
  const goTo = (row: Row | undefined) => row && setTarget({ id: row.id });

  // ---- Changes ----

  /** Photos of removed rows and of retakes. Deleted once no row needs them and there is no **Undo**. */
  const spare = useRef(new Set<string>());
  async function tidy() {
    const ids = [...spare.current];
    spare.current.clear();
    if (!ownerKey || !ids.length) return;
    await stored(); // Until then the stored batch may still name them.
    await deletePhotos(ownerKey, ids.filter((one) => !rowsNow().some((row) => row.coverId === one)));
  }

  const close = useEffectEvent(() => void tidy().catch(() => {}));
  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
      close(); // **Undo** is gone too.
    };
  }, []);

  /** **Undo** is offered until the next action. */
  function forget() {
    setRemoved(null);
    void tidy().catch(() => {}); // What is left is deleted when the page opens.
  }

  function act(action: ReviewAction) {
    forget();
    if (action.type === "review/remove") {
      const index = rows.findIndex((row) => row.id === action.id);
      spare.current.add(rows[index].coverId);
      setRemoved({ row: rows[index], index });
    }
    dispatch(action);
  }

  function undo({ row, index }: { row: Row; index: number }) {
    dispatch({ type: "review/restore", row, index });
    setRemoved(null);
    goTo(row);
  }

  // ---- The AI, for one row ----

  type Work = (row: Row, say: (more: Partial<Running>) => void) => Promise<void>;

  /** If it fails, the row stays as it was. */
  function ask(rowId: string, words: string, end: string, work: Work) {
    const attempt = () =>
      runAlone({ batchId, rowId, words }, async (say) => {
        const row = rowsNow().find((one) => one.id === rowId);
        if (!row) return; // Removed since.
        setDone("");
        await stored();
        await work(row, say);
        setDone(end);
      });
    forget();
    return attempt().catch((error) =>
      // After waiting for so long, it does not go on by itself.
      showError(error, toApiError(error).action === "wait" ? undefined : attempt),
    );
  }

  function sort({ id }: Row, number: number) {
    return ask(id, `Sorting row ${number}…`, `Row ${number} is sorted.`, async (row, say) => {
      const result = await sortBook(row, (wait) => say({ wait }));
      if (result.status === "error") throw new ApiError(result.error ?? "invalid_model_reply");
      dispatch({ type: "review/sorted", row, result });
    });
  }

  function retake({ id }: Row, number: number, file: File) {
    const coverId = crypto.randomUUID();
    let photo: Blob | undefined;
    let cover: ExtractItem | undefined;
    const end = `Row ${number} has a new photo.`;
    return ask(id, `Reading the new photo of row ${number}…`, end, async (row, say) => {
      const onWait = (wait: number | null) => say({ wait });
      spare.current.delete(coverId); // Left there by a try that failed.
      let unused = coverId;
      try {
        photo ??= await prepare(file);
        await putPhoto(coverId, photo); // First: with a full storage, the AI is not asked.
        cover ??= await readCover(id, coverId, photo, onWait);
        say({ words: `Sorting row ${number}…` });
        const { title, author, publisher } = cover;
        const sorting = title || author || publisher ? sortBook({ id, title, author, publisher }, onWait) : null;
        const result = await sorting?.catch((error) => {
          // The reading used up a try of its own, so it is kept. The genre can still be chosen by hand.
          if (toApiError(error).code === "demo_limit_reached") return void showError(error);
          throw error;
        });
        const { rows } = dispatch({ type: "review/retaken", row, coverId, cover, result: result ?? null }).current;
        if (rows.some((one) => one.coverId === coverId)) unused = row.coverId;
      } finally {
        spare.current.add(unused);
      }
    });
  }

  const agreed = (title: string, start: () => unknown) =>
    mode === "demo" ? setTrying({ title, start, since: performance.now() }) : start();

  // ---- Save ----

  function save() {
    forget();
    setDone("");
    const { reasons, first } = blockers(rows);
    setProblem(first ? reasons : null);
    if (first) return goTo(first);
    if (!toSave(rows).length) return setAsking(true);
    dispatch({ type: "review/saving" });
    return send(false);
  }

  /** `again`: the answer to an earlier try is not known. Exactly the same rows, as they are locked. */
  async function send(again: boolean) {
    const sent = toSave(rows);
    await runAlone({ batchId, rowId: null, words: `Saving ${count(sent.length, "book")}…` }, async () => {
      let save: () => Promise<SaveResult[]>;
      let lost = 0;
      try {
        if (mode === "demo") {
          const list = genres ?? (await reload());
          save = () => saveDemoRows(sent, list);
        } else {
          const photos = await uploadPhotos(sent, getPhoto);
          lost = sent.length - photos.length;
          save = () => saveRows(sent, photos);
        }
        await stored(); // Last: it fails once the demo was left, and then nothing may be written any more.
      } catch (error) {
        if (!again) dispatch({ type: "review/reopen" });
        return showError(error);
      }
      let results: SaveResult[];
      try {
        results = await save();
      } catch (error) {
        return refused(error, again);
      }
      window.dispatchEvent(new Event(BOOKS_SAVED));
      const words = savedWords(sent, results);
      await leave(lost ? `${words} ${count(lost, "photo")} could not be kept.` : words);
    }).catch(showError);
  }

  /** Lists the reasons and goes to the row, or says it at the top of another screen. */
  function notSaved(why: string, rows: Row[], row: Row | undefined) {
    if (!onScreen.current) return showError(new ApiError("invalid_input", why));
    setProblem([`${why}.`, ...blockers(rows).reasons]);
    goTo(row);
  }

  async function refused(reason: unknown, again: boolean) {
    const error = toApiError(reason);
    if (isUnclear(reason, again)) {
      setUnclear(error);
      if (error.action === "sign_in") showError(error, () => send(true));
      return;
    }
    setUnclear(null);
    if (error.code === "duplicate" && error.items?.length) {
      const items = error.items as SaveDuplicate[];
      // A Book in a genre that is new here would lose it again at once.
      const known = new Set(subgenresOf(genres ?? []));
      if (items.some(({ book }) => !known.has(book.subgenre_id))) await reload().catch(() => {});
      const { rows } = dispatch({ type: "review/duplicates", items }).current;
      const words = `Nothing was saved: ${count(items.length, "book is", "books are")} already in the Catalog`;
      return notSaved(words, rows, rows.find((row) => items.some((item) => item.receipt === row.receipt)));
    }
    if (error.code === "not_found") {
      const list = await reload().catch((failed) => void showError(failed, reload));
      dispatch({ type: "review/reopen" });
      if (!list) return;
      const { rows } = dispatch({ type: "genres", subgenreIds: subgenresOf(list) }).current;
      const { first } = blockers(rows);
      return first ? notSaved("Nothing was saved: a genre was deleted meanwhile", rows, first) : showError(error);
    }
    dispatch({ type: "review/reopen" });
    showError(error);
  }

  /** Not at once: the second half of a double tap must meet the same button, not a cover of the next batch. */
  async function leave(words: string) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await clear().catch(() => {}); // What could not be stored is asked for again when the page opens.
    showInfo(words);
  }

  function discard() {
    forget();
    const leaving = () => leave("The batch was discarded.");
    return runAlone({ batchId, rowId: null, words: "Discarding the batch…" }, leaving).catch(showError);
  }

  // ---- The screen ----

  const open = saving && running?.rowId !== null; // Nothing is running, and nobody knows whether it was saved.
  const check = rows.filter(needsCheck);
  const same = rows.filter((row) => twins.has(row.id));
  const items: ReactNode[] = rows.map((row, at) => (
    <li key={row.id}>
      <ReviewRow
        ref={(place) => void (place ? places.current.set(row.id, place) : places.current.delete(row.id))}
        row={row}
        number={at + 1}
        twin={twins.get(row.id)}
        genres={genres}
        locked={saving}
        busy={running?.rowId === row.id ? running : null}
        waiting={!!running}
        act={act}
        onSort={() => agreed(`Re-sort row ${at + 1}?`, () => sort(row, at + 1))}
        onRetake={(file) => agreed(`Retake row ${at + 1}?`, () => retake(row, at + 1, file))}
      />
    </li>
  ));
  if (removed && !saving) items.splice(removed.index, 0, <Removed key="removed" {...removed} onUndo={() => undo(removed)} />);

  return (
    <section aria-labelledby="review-title" className="@container grid gap-4">
      <div className="flex flex-wrap items-center gap-x-4">
        <h2 id="review-title" className="text-lg font-semibold">
          Review
        </h2>
        {rows.length > 0 && (
          <p className="-mx-2 flex flex-wrap items-center">
            <Jump to={() => goTo(rows[0])} words={count(rows.length, "book")} more={!!check.length || !!same.length} />
            {!!check.length && <Jump to={() => goTo(check[0])} words={`${check.length} to check`} more={!!same.length} />}
            {!!same.length && <Jump to={() => goTo(same[0])} words={count(same.length, "duplicate")} />}
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {running ? running.words : done}
      </p>

      <div className="grid gap-3">
        <div
          aria-hidden
          className={`hidden px-3 text-sm font-medium text-muted @4xl:grid ${COLUMNS} ${rows.length ? "" : "@4xl:hidden"}`}
        >
          {["Photo", "Title", "Author", "Publisher", "Genre", "Sub-genre", "Copies"].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
        <ol className="grid gap-3 @4xl:[&_label]:sr-only">{items}</ol>
        {!rows.length && <p className="text-muted">No books are left in this batch.</p>}
      </div>

      <div
        className={
          "z-10 grid gap-2 rounded-2xl border border-line bg-paper p-2 shadow-sm [@media(min-height:30rem)]:sticky " +
          "bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-4"
        }
      >
        {open ? (
          <Notice tone="error">
            {unclear ? explain(unclear, { mode, batchKept: true }) : "The save was interrupted."} The books may be saved
            already, so the rows are locked. <strong>Try again</strong> sends the same rows: nothing is counted twice.
          </Notice>
        ) : (
          problem &&
          !saving && (
            <Notice tone="error" onClose={() => setProblem(null)}>
              {problem.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
            </Notice>
          )
        )}
        <div className="flex flex-wrap gap-2">
          {(rows.length > 0 || saving) && (
            <Button
              key="save"
              disabled={!!running}
              onClick={open ? () => send(true) : save}
              className="flex-1 md:flex-none md:px-8"
            >
              {open ? "Try again" : saving ? "Saving…" : "Save"}
            </Button>
          )}
          {!saving && (
            <Button
              variant="plain"
              disabled={!!running}
              onClick={() => (rows.length ? setAsking(true) : discard())}
              className="text-danger!"
            >
              Discard batch
            </Button>
          )}
        </div>
      </div>

      <Dialog open={!!trying} onClose={() => setTrying(null)} title={trying?.title ?? ""}>
        <p className="mb-5">This uses one of today&apos;s two tries.</p>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={(event) => {
              // The second half of a double tap on **Re-sort** may land here: nobody has read the question yet.
              if (!trying || event.timeStamp - trying.since < 500) return;
              setTrying(null);
              void trying.start();
            }}
          >
            Continue
          </Button>
          <Button variant="secondary" onClick={() => setTrying(null)}>
            Cancel
          </Button>
        </div>
      </Dialog>

      <Dialog open={asking} onClose={() => !running && setAsking(false)} title="Discard this batch?">
        <p className="mb-5">
          {!toSave(rows).length && "Every row is skipped, so there is nothing to save. "}
          {count(rows.length, "book")} and the photos are deleted from this browser. The Catalog does not change.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" onClick={discard}>
            Discard
          </Button>
          <Button variant="secondary" disabled={!!running} onClick={() => setAsking(false)}>
            Keep
          </Button>
        </div>
      </Dialog>
    </section>
  );
}

/** One number of the summary. Goes to the first such row. */
const Jump = ({ to, words, more }: { to: () => void; words: string; more?: boolean }) => (
  <span className="flex items-center">
    <Button variant="plain" onClick={to} className="px-2! whitespace-nowrap underline underline-offset-4">
      {words}
    </Button>
    {more && <span className="-ml-2">,</span>}
  </span>
);

/** In the place of the row. Takes the focus, because the button that had it is gone. */
function Removed({ row, onUndo }: { row: Row; onUndo: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);
  return (
    <li className="flex flex-wrap items-center gap-x-4 rounded-2xl border border-dashed border-muted px-4 py-2">
      <p role="status" className="min-w-0 flex-1 truncate text-sm">
        Removed: {row.title || "a book without a title"}
      </p>
      <Button ref={button} variant="secondary" onClick={onUndo}>
        Undo
      </Button>
    </li>
  );
}
