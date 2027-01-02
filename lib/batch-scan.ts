import type { Action, Batch, Field, Job, Row, State } from "@/lib/batch";
import type { BookText, ClassifyItem, ExtractItem } from "@/lib/types";

/** What a scan does to the batch. */
export type ScanAction =
  /** **Scan** or **Continue scan**. Keeps a job that can be sent again as it was. */
  | { type: "scan/start" }
  /** The photos have been looked up. The ones of these rows are gone from the browser. */
  | { type: "scan/photos"; missing: string[] }
  /** The next request. Stored before it is sent. */
  | { type: "scan/send"; job: Job }
  /** The reply to a job. Applies it and clears the job in one step. */
  | { type: "scan/read"; requestId: string; items: ExtractItem[] }
  | { type: "scan/sorted"; requestId: string; items: ClassifyItem[] }
  /** Finished, stopped, failed or interrupted. `keepJob`: nobody knows whether the server has the answer. */
  | { type: "scan/end"; keepJob: boolean };

const LOW_CONFIDENCE = 0.75;
const TEXTS = ["title", "author", "publisher"] as const;
type TextField = (typeof TEXTS)[number];

/** The next **Scan** reads it. */
export const isUnread = (row: Row) => row.read === "waiting";
/** The next **Scan** sorts it. */
export const isUnsorted = (row: Row) => row.read === "ok" && !row.sorted && TEXTS.some((field) => row[field].trim());

/** A new request for these rows. */
export const newJob = (kind: Job["kind"], rows: Row[]): Job => ({
  requestId: crypto.randomUUID(),
  kind,
  rowIds: rows.map((row) => row.id),
  skipCache: false,
  sent: rows.map((row) => mark(kind, row)),
});

/** Another mark means another photo or text than the one that was sent. */
const mark = (kind: Job["kind"], row: Row) =>
  kind === "extract" ? row.coverId : JSON.stringify(TEXTS.map((field) => row[field]));

const unchanged = (job: Job, row: Row) => {
  const sent = job.sent?.[job.rowIds.indexOf(row.id)];
  return sent === undefined || sent === mark(job.kind, row);
};

export function scan(state: State, action: Action): State {
  const { current } = state;
  const { phase, job } = current;
  const change = (values: Partial<Batch>): State => ({ ...state, current: { ...current, ...values } });
  const scanning = phase === "scanning";

  switch (action.type) {
    case "scan/start":
      if (phase !== "collecting" && phase !== "review") return state;
      return change({ phase: "scanning", job: again(current) });
    case "scan/photos": {
      if (!scanning) return state;
      const error = { status: "error", error: "invalid_model_reply" } as const;
      const rows = current.rows.map((row) => (action.missing.includes(row.id) ? withReading(row, error) : row));
      return change({ rows, job: again({ ...current, rows }) });
    }
    case "scan/send":
      return scanning ? change({ job: action.job }) : state;
    case "scan/read":
    case "scan/sorted": {
      // A late reply to a batch that is gone, or to a job that was given up.
      if (!scanning || job?.requestId !== action.requestId) return state;
      const rows =
        action.type === "scan/read"
          ? apply(current.rows, action.items, (row, item) =>
              isUnread(row) && unchanged(job, row) ? withReading(row, item) : row,
            )
          : apply(current.rows, action.items, (row, item) => {
              if (row.sorted) return row;
              // The user corrected the text meanwhile. That keeps the genre, but it may be another book now.
              return unchanged(job, row) ? withSorting(row, item) : { ...withSorting(row, item), match: null };
            });
      return change({ rows, job: null });
    }
    case "scan/end":
      return scanning ? change({ phase: "review", job: action.keepJob ? job : null }) : state;
    default:
      return state;
  }
}

/** Only rows that are still there: a removed one does not come back. */
function apply<Item extends { id: string }>(rows: Row[], items: Item[], change: (row: Row, item: Item) => Row): Row[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return rows.map((row) => {
    const item = byId.get(row.id);
    return item ? change(row, item) : row;
  });
}

/** The job, if sending it again would be exactly the same request and still of use. */
function again({ rows, job }: Batch): Job | null {
  if (!job || job.skipCache) return null; // `skipCache`: one row's own request, not part of a scan.
  const open = job.kind === "extract" ? isUnread : isUnsorted;
  const same = job.rowIds.every((id) => rows.some((row) => row.id === id && open(row) && unchanged(job, row)));
  return same ? job : null;
}

type Reading = Pick<ExtractItem, "status" | "error"> &
  Partial<BookText & Pick<ExtractItem, "confidence" | "field_confidence">>;

/** The row after its cover was read. Text that the user typed in the meantime stays. */
export function withReading(row: Row, item: Reading): Row {
  const typed = (field: TextField) => row[field].trim() !== "";
  const texts = Object.fromEntries(TEXTS.map((field) => [field, typed(field) ? row[field] : (item[field] ?? "")]));
  const genre: Field[] = row.check.includes("genre") ? ["genre"] : [];
  const failed = item.status !== "ready" && item.status !== "needs_attention";
  if (failed) {
    if (typed("title")) return { ...row, read: "ok", error: undefined, check: genre };
    return { ...row, read: item.status as Row["read"], error: item.error, check: ["title", ...genre] };
  }

  let check: TextField[] = [];
  if (item.status === "needs_attention") {
    check = TEXTS.filter((field) =>
      item[field] ? (item.field_confidence?.[field] ?? 0) < LOW_CONFIDENCE : field === "title",
    );
    if (!check.length) check = ["title"];
  }
  check = check.filter((field) => !typed(field));
  return { ...row, ...texts, read: "ok", error: undefined, check: [...check, ...genre] };
}

/** The row after the AI or the Catalog gave it a genre. `duplicate` inside the batch is left to the review. */
export function withSorting(row: Row, item: ClassifyItem): Row {
  const match = item.duplicate?.type === "catalog" ? item.duplicate.book : null;
  const check: Field[] = row.check.filter((field) => field !== "genre");
  if (item.status !== "ready") check.push("genre");
  return { ...row, subgenreId: match?.subgenre_id ?? item.subgenre_id, sorted: true, check, match };
}
