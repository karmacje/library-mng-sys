"use client";

import { useEffect, useRef, useState } from "react";

import { SignIn } from "@/components/auth/sign-in";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/notice";
import type { Batch } from "@/lib/batch";
import { isUnread, isUnsorted } from "@/lib/batch-scan";
import { ApiError, explain, toApiError } from "@/lib/errors";
import { runScan } from "@/lib/scan";
import { useBatch } from "@/lib/use-batch";

/** **Scan**, progress, **Stop** and **Continue scan**. Nothing of one batch stays for the next. */
export function Scan() {
  const { state } = useBatch();
  return <BatchScan key={state.current.id} />;
}

function BatchScan() {
  const draft = useBatch();
  const {
    dispatch,
    state: { current },
  } = draft;
  // A scan runs only while this is on the screen, so at first it can only be one that was cut off.
  const [interrupted, setInterrupted] = useState(current.phase === "scanning");
  const [finished, setFinished] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [wait, setWait] = useState<number | null>(null);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  /** The running scan. `leave` ends it at once, `stop` after the running request. */
  const run = useRef<{ leave: AbortController; stop: AbortController } | null>(null);
  const closing = useRef(false);

  useEffect(() => {
    // Another page or another person: the stored job is sent again when the user comes back and continues.
    const leave = () => run.current?.leave.abort();
    // A page that closes cuts off its request. Without `beforeunload`, which comes before that, it would look
    // like a lost connection. Not every phone sends it.
    const close = () => {
      closing.current = true;
      leave();
    };
    const back = () => void (closing.current = false); // The browser brought the same page back.
    window.addEventListener("beforeunload", close);
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", back);
    return () => {
      window.removeEventListener("beforeunload", close);
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", back);
      leave();
    };
  }, []);

  // A page that is closing stays in `scanning`, so that the next one knows that the scan was cut off.
  useEffect(() => {
    if (interrupted && !closing.current) dispatch({ type: "scan/end", keepJob: true });
  }, [current, dispatch, interrupted]);

  async function start() {
    if (run.current) return;
    const { leave, stop } = (run.current = { leave: new AbortController(), stop: new AbortController() });
    setInterrupted(false);
    setFinished(false);
    setStopping(false);
    setProblem(null);
    if (current.phase === "collecting") draft.closeProblems(); // About covers of a batch that is closed now.
    dispatch({ type: "scan/end", keepJob: true }); // One that was cut off, while the page did not close after all.
    try {
      await runScan(draft, { signal: leave.signal, stop: stop.signal, onWait: setWait });
      if (leave.signal.aborted) setInterrupted(true);
      else setFinished(true);
    } catch (reason) {
      const error = toApiError(reason);
      setProblem(error);
      setSigningIn(error.code === "unauthenticated");
    } finally {
      run.current = null;
    }
  }

  function halt() {
    run.current?.stop.abort();
    setStopping(true);
  }

  const scanning = current.phase === "scanning" && !interrupted;
  const left = current.phase === "review" || interrupted ? whatIsLeft(current) : "";
  // Photos that are still being added would end up in the next batch.
  const adding = current.phase === "collecting" && draft.adding !== null;
  const canScan = current.phase === "collecting" && current.rows.length > 0;
  const label = scanning ? (stopping ? "Stopping…" : "Stop") : left ? "Continue scan" : canScan ? "Scan" : "";

  let status = "";
  if (scanning) status = doing(current);
  else if (left) status = interrupted ? `The scan was interrupted. ${left}` : left;
  else if (finished && current.phase === "review") status = "The scan is finished.";

  return (
    <>
      {problem && <ErrorNotice error={problem} onClose={() => setProblem(null)} />}
      <SignIn
        open={signingIn}
        onClose={() => setSigningIn(false)}
        onDone={() => {
          setSigningIn(false);
          setProblem(null);
        }}
      />
      {/* Always there, because a status is only announced when it changes inside the page. */}
      <section
        aria-label={label ? "Scan" : undefined}
        className={label ? "grid gap-3 rounded-2xl border border-line bg-paper p-4 md:p-6" : "sr-only"}
      >
        <p role="status" className={`font-medium ${status ? "" : "sr-only"}`}>
          {status}
          {scanning && wait !== null && (
            <span className="block text-sm font-normal text-muted">
              {explain(new ApiError("rate_limited"), { continues: true })}
              {/* Not announced: a screen reader would read every second. */}
              <span aria-hidden>{` ${wait} s`}</span>
            </span>
          )}
        </p>
        {scanning && <Progress batch={current} />}
        {label && (
          <MainButton label={label} busy={(scanning && stopping) || adding} onClick={scanning ? halt : () => void start()} />
        )}
      </section>
    </>
  );
}

/**
 * One button for everything, so that it keeps the focus. It rests for a moment after each tap and each new
 * label: the second half of a double tap on **Scan** must not count as **Stop**, nor as another **Scan**.
 */
function MainButton({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  const [taps, setTaps] = useState(0);
  const now = `${label} ${taps}`;
  const [rested, setRested] = useState(now);
  useEffect(() => {
    const timer = setTimeout(() => setRested(now), 500);
    return () => clearTimeout(timer);
  }, [now]);
  return (
    <Button
      variant={label.startsWith("Stop") ? "secondary" : "primary"}
      busy={busy || rested !== now}
      onClick={() => {
        setTaps(taps + 1);
        onClick();
      }}
      className="w-full sm:w-auto sm:justify-self-start sm:px-8"
    >
      {label}
    </Button>
  );
}

/** Sorting counts as much as one group of covers. */
function Progress({ batch }: { batch: Batch }) {
  const read = batch.rows.filter((row) => !isUnread(row)).length;
  return (
    <progress
      aria-label="Scan progress"
      value={read}
      max={batch.rows.length + Math.min(batch.rows.length, 6)}
      className="h-2 w-full appearance-none overflow-hidden rounded-full bg-line [&::-moz-progress-bar]:bg-green [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-green [&::-webkit-progress-value]:transition-[width]"
    />
  );
}

function doing({ rows, job }: Batch): string {
  if (!job) return "Starting…";
  if (job.kind === "classify") return `Sorting ${books(job.rowIds.length)}`;
  const read = rows.filter((row) => !isUnread(row)).length;
  return `Reading ${Math.min(read + job.rowIds.length, rows.length)} of ${rows.length}`;
}

function whatIsLeft({ rows }: Batch): string {
  const unread = rows.filter(isUnread).length;
  const unsorted = rows.filter(isUnsorted).length;
  if (unread) return `${unread} ${unread === 1 ? "cover is" : "covers are"} not read yet.`;
  return unsorted ? `${books(unsorted)} ${unsorted === 1 ? "is" : "are"} not sorted yet.` : "";
}

const books = (count: number) => `${count} ${count === 1 ? "book" : "books"}`;
