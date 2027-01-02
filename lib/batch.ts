import { review, type ReviewAction } from "@/lib/batch-review";
import { scan, type ScanAction } from "@/lib/batch-scan";
import type { Mode } from "@/lib/session";
import type { Book } from "@/lib/types";

/** Batch types and the one reducer. Pure: no browser calls. */

export type Field = "title" | "author" | "publisher" | "genre";

export type Row = {
  id: string;
  /** Made with the row and never changed, so that a repeated save cannot count twice. */
  receipt: string;
  coverId: string;
  read: "waiting" | "ok" | "unreadable" | "non_book" | "error";
  error?: string;
  title: string;
  author: string;
  publisher: string;
  copies: number;
  subgenreId: string | null;
  /** The AI or the user has dealt with the genre. */
  sorted: boolean;
  /** Highlighted fields. */
  check: Field[];
  /** The same book in the Catalog. */
  match: Book | null;
  action: "add_copy" | "skip" | null;
};

export type Job = {
  requestId: string;
  kind: "extract" | "classify";
  rowIds: string[];
  skipCache: boolean;
  /** What was sent for each row, to notice a later edit. Written and read by the scan. */
  sent?: string[];
};

export type Batch = {
  id: string;
  phase: "collecting" | "scanning" | "review" | "saving";
  rows: Row[];
  job: Job | null;
};

/** Covers captured after **Scan** go to `next`. */
export type State = { current: Batch; next: Batch | null };

export type CaptureAction =
  | { type: "load"; state: State }
  /** New covers, for the batch that is open. */
  | { type: "add"; rows: Row[] }
  /** A cover of the batch that is open gets another photo and keeps its place. */
  | { type: "retake"; rowId: string; coverId: string }
  /** Takes a cover out of the batch that is open. */
  | { type: "remove"; rowId: string }
  /** `current` is saved or discarded: `next` takes its place. */
  | { type: "clear" }
  /** The genre list changed. Holds every sub-genre that exists. */
  | { type: "genres"; subgenreIds: string[] };

/** Scan and review actions start with `scan/` and `review/`, so that names never meet. */
export type Action = CaptureAction | ScanAction | ReviewAction;

export const newBatch = (): Batch => ({ id: crypto.randomUUID(), phase: "collecting", rows: [], job: null });

export const newState = (): State => ({ current: newBatch(), next: null });

export const newRow = (values: Partial<Row> = {}): Row => ({
  id: crypto.randomUUID(),
  receipt: crypto.randomUUID(),
  coverId: crypto.randomUUID(),
  read: "waiting",
  title: "",
  author: "",
  publisher: "",
  copies: 1,
  subgenreId: null,
  sorted: false,
  check: [],
  match: null,
  action: null,
  ...values,
});

export const batchLimit = (mode: Mode) => (mode === "demo" ? 5 : 30);

/** The batch that takes new covers: `next`, which may not exist yet, once **Scan** was tapped. */
export const openBatch = ({ current, next }: State): Batch | null => (current.phase === "collecting" ? current : next);

/** Each part returns the same state for an action it does not know. */
export const reduce = (state: State, action: Action): State =>
  review(scan(capture(state, action), action), action);

function capture(state: State, action: Action): State {
  switch (action.type) {
    case "load":
      return action.state;
    case "add":
      return changeOpen(state, (rows) => [...rows, ...action.rows]);
    case "retake": {
      const { rowId, coverId } = action;
      return changeOpen(state, (rows) => rows.map((row) => (row.id === rowId ? { ...row, coverId } : row)));
    }
    case "remove":
      return changeOpen(state, (rows) => rows.filter((row) => row.id !== action.rowId));
    case "clear":
      return { current: state.next ?? newBatch(), next: null };
    case "genres": {
      const ids = new Set(action.subgenreIds);
      const current = withoutLostGenres(state.current, ids);
      const next = state.next && withoutLostGenres(state.next, ids);
      return current === state.current && next === state.next ? state : { current, next };
    }
    default:
      return state;
  }
}

/** A `next` batch exists only while it has covers. */
function changeOpen(state: State, change: (rows: Row[]) => Row[]): State {
  const { current } = state;
  if (current.phase === "collecting") return { ...state, current: { ...current, rows: change(current.rows) } };
  const next = state.next ?? newBatch();
  const rows = change(next.rows);
  return { ...state, next: rows.length ? { ...next, rows } : null };
}

/** Rows whose sub-genre is gone lose it and are highlighted. A Catalog match goes too: its Book was moved. */
function withoutLostGenres(batch: Batch, ids: Set<string>): Batch {
  const lost = (row: Row) => row.subgenreId !== null && !ids.has(row.subgenreId);
  // An unfinished save must send exactly the same rows again.
  if (batch.phase === "saving" || !batch.rows.some(lost)) return batch;
  const rows = batch.rows.map((row): Row => {
    if (!lost(row)) return row;
    const check: Field[] = row.check.includes("genre") ? row.check : [...row.check, "genre"];
    return { ...row, subgenreId: null, check, match: null, action: null };
  });
  return { ...batch, rows };
}
