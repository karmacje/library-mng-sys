import { review, type ReviewAction } from "@/lib/batch-review";
import { scan, type ScanAction } from "@/lib/batch-scan";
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

/** Each part returns the same state for an action it does not know. */
export const reduce = (state: State, action: Action): State =>
  review(scan(capture(state, action), action), action);

function capture(state: State, action: Action): State {
  switch (action.type) {
    case "load":
      return action.state;
    case "add": {
      const { current } = state;
      if (current.phase === "collecting") {
        return { ...state, current: { ...current, rows: [...current.rows, ...action.rows] } };
      }
      const next = state.next ?? newBatch();
      return { ...state, next: { ...next, rows: [...next.rows, ...action.rows] } };
    }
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
