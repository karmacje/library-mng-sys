import { count, MAX_COPIES } from "@/lib/batch-review";

/** What the owner decided about the flagged rows of a file. Python finds them: `issues` of the preview. */

/** In the order of the preview. */
export const KINDS = [
  "title",
  "text",
  "copies",
  "pasted",
  "series",
  "alike",
  "repeated",
  "marks",
  "capitals",
  "many",
  "author",
] as const;
export type Kind = (typeof KINDS)[number];
/** Until they are changed, these rows cannot be imported. */
export const REFUSED: readonly Kind[] = ["title", "text", "copies"];

const TEXTS = ["title", "author", "publisher"] as const;
const FIELDS = [...TEXTS, "copies"] as const;
type Field = (typeof FIELDS)[number];
const MAX_TEXT = 1000;

/** `copies` is null when they cannot be read, or the row cannot be imported. */
export type Texts = { title: string; author: string; publisher: string; copies: number | null };
/** A field that is there replaces the cell. */
export type RowFix = { title?: string; author?: string; publisher?: string; copies?: number; skip?: boolean };
/** `block` is the place in `blocks`, `row` the row in Excel. `fix` is a suggestion. */
export type IssueRow = Texts & { block: number; row: number; fix?: RowFix };
/** As the file has it. `fix` is what the owner did, `text` why the row could not be imported as it was. */
export type ChangedRow = IssueRow & { fix: RowFix; text?: string };
export type Issue = { kind: Kind; rows: IssueRow[]; text?: string };

/** One fix for each row, under its `rowKey`. */
export type Fixes = Record<string, RowFix>;
/** An issue with a name that stays the same as long as its rows do. */
export type Case = Issue & { id: string };
/** One press of a button. `row` is null when it was for the whole case. `typed`: see `Work`. */
type Step = { id: string; row: string | null; changes: Fixes; typed: string[] };
export type Work = {
  /** What the last check was made with, and the only thing that is imported. */
  fixes: Fixes;
  /** The fields in it that the owner typed, as "0:12 title". A suggestion for many rows never replaces them. */
  typed: string[];
  /** The rows that lose their fix with the next check. */
  undone: string[];
  /** What was done since. */
  steps: Step[];
  /** The IDs of the cases that are fine. */
  fine: string[];
};
export const NO_WORK: Work = { fixes: {}, typed: [], undone: [], steps: [], fine: [] };

export const rowKey = ({ block, row }: { block: number; row: number }) => `${block}:${row}`;

/** Without those that the owner has called fine. */
export function toCases(issues: Issue[], fine: string[]): Case[] {
  const known = isFine(fine);
  return issues
    .map((issue) => ({ ...issue, id: [issue.kind, ...issue.rows.map(rowKey)].join(" ") }))
    .filter((one) => !known(one));
}

/** A case is fine with fewer rows too: the others were left out or changed since. */
function isFine(fine: string[]) {
  const marks = new Map<string, Set<string>[]>();
  for (const id of fine) {
    const [kind, ...rows] = id.split(" ");
    const mark = new Set(rows);
    for (const row of rows) {
      const key = `${kind} ${row}`;
      marks.set(key, [...(marks.get(key) ?? []), mark]);
    }
  }
  return ({ kind, rows }: Issue) =>
    !!marks.get(`${kind} ${rowKey(rows[0])}`)?.some((mark) => rows.every((row) => mark.has(rowKey(row))));
}

/** Later steps win, field by field. */
function merge(fixes: Fixes, steps: Step[]): Fixes {
  const all = { ...fixes };
  for (const { changes } of steps) {
    for (const [key, fix] of Object.entries(changes)) all[key] = { ...all[key], ...fix };
  }
  return all;
}

/** Everything that was decided, for the next check. */
export function allFixes({ fixes, undone, steps }: Work): Fixes {
  const left = { ...fixes };
  for (const key of undone) delete left[key];
  return merge(left, steps);
}

const fieldKey = (row: string, field: string) => `${row} ${field}`;

/** The typed fields as of now. A suggestion that the owner used for one row replaces what was typed there. */
function typedFields({ typed, undone, steps }: Work): Set<string> {
  const all = new Set(typed.filter((one) => !undone.includes(one.split(" ")[0])));
  for (const step of steps) {
    const own = new Set(step.typed);
    for (const [row, fix] of Object.entries(step.changes)) {
      for (const field of Object.keys(fix)) {
        const key = fieldKey(row, field);
        if (own.has(key)) all.add(key);
        else all.delete(key);
      }
    }
  }
  return all;
}

/** Everything that was decided, as the next check has it. */
export const settle = (work: Work): Work => ({
  ...NO_WORK,
  fixes: allFixes(work),
  typed: [...typedFields(work)],
  fine: work.fine,
});

/** If a check is needed before the import. */
export const isOpen = ({ undone, steps }: Work) => undone.length > 0 || steps.length > 0;

/** As the API wants them. */
export const toList = (fixes: Fixes) =>
  Object.entries(fixes).map(([key, fix]) => {
    const [block, row] = key.split(":").map(Number);
    return { block, row, ...(fix.skip ? { skip: true } : fix) };
  });

// ---- What was done ----

const TOGETHER: readonly Kind[] = ["alike", "repeated"];

export type Seen = {
  /** What changes in each row since the last check. The texts of the rows have the older fixes in them. */
  changes: Fixes;
  /** The fields that the owner typed. */
  typed: Set<string>;
  /** The cases that need no second look. */
  done: Set<string>;
  /** Those with a row that loses its fix: their texts are only right again after the next check. */
  stale: Set<string>;
};

export function look(cases: Case[], work: Work): Seen {
  const { undone, steps, fine } = work;
  const typed = typedFields(work);
  const back = new Set(undone);
  const stale = new Set(cases.filter(({ rows }) => rows.some((row) => back.has(rowKey(row)))).map(({ id }) => id));
  const changes = merge({}, steps);
  const whole = new Set(fine);
  const touched = new Set<string>();
  for (const { id, row } of steps) {
    if (row === null) whole.add(id);
    else touched.add(`${id} ${row}`);
  }
  const done = cases.filter((one) => {
    const { id, kind, rows } = one;
    if (whole.has(id) || stale.has(id)) return true;
    // The owner typed everything that would be suggested.
    if (rows.some(({ fix }) => fix) && !hasSuggestion(one, typed)) return true;
    const left = rows.filter((row) => !changes[rowKey(row)]?.skip && !touched.has(`${id} ${rowKey(row)}`));
    return left.length <= (TOGETHER.includes(kind) ? 1 : 0);
  });
  return { changes, typed, done: new Set(done.map(({ id }) => id)), stale };
}

/** What was done to the case as a whole. */
export const decision = ({ id }: Case, { steps, fine }: Work) =>
  fine.includes(id) ? "fine" : steps.some((step) => step.id === id && step.row === null) ? "changed" : null;

/** Takes the place of what the same case, or the same row of it, said before. */
export const change = (work: Work, { id }: Case, row: string | null, changes: Fixes, typed: string[] = []): Work => ({
  ...work,
  steps: [...work.steps.filter((step) => step.id !== id || step.row !== row), { id, row, changes, typed }],
});

/** The fields of these changes, for `typed`. Without those that say the same as `old`. */
export const fieldsOf = (changes: Fixes, old?: Texts) =>
  Object.entries(changes).flatMap(([row, fix]) =>
    FIELDS.filter((field) => fix[field] !== undefined && fix[field] !== old?.[field]).map((field) =>
      fieldKey(row, field),
    ),
  );

export const leaveOut = (rows: IssueRow[]): Fixes =>
  Object.fromEntries(rows.map((row) => [rowKey(row), { skip: true }]));

/** The suggestion for a row, without the fields in `typed`. */
export function suggestionFor(row: IssueRow, typed: Set<string>): RowFix | undefined {
  const open = Object.entries(row.fix ?? {}).filter(([field]) => !typed.has(fieldKey(rowKey(row), field)));
  return open.length ? Object.fromEntries(open) : undefined;
}

export const hasSuggestion = ({ rows }: Case, typed: Set<string>) => rows.some((row) => suggestionFor(row, typed));

/** `typed`: the fields that stay as they are. */
export function suggest(work: Work, cases: Case[], typed: Set<string>): Work {
  const ids = new Set(cases.map(({ id }) => id));
  const steps = cases.map(({ id, rows }) => ({
    id,
    row: null,
    changes: Object.fromEntries(
      rows.flatMap((row) => {
        const fix = suggestionFor(row, typed);
        return fix ? [[rowKey(row), fix]] : [];
      }),
    ),
    typed: [],
  }));
  return { ...work, steps: [...work.steps.filter(({ id, row }) => row !== null || !ids.has(id)), ...steps] };
}

export const callFine = (work: Work, cases: Case[]): Work => ({
  ...work,
  fine: [...work.fine, ...cases.map(({ id }) => id)],
});

/** Takes back what was said about the whole case, or about one row of it. */
export function undo({ steps, fine, ...work }: Work, { id, rows }: Case, row: string | null): Work {
  // A row can also be left out by another case. Then its button here brings it back.
  const back = row ?? (rows.length === 1 ? rowKey(rows[0]) : null);
  return {
    ...work,
    steps: steps
      .filter((step) => step.id !== id || step.row !== row)
      .map((step) => {
        if (!back || !step.changes[back]?.skip) return step;
        const changes = { ...step.changes };
        delete changes[back];
        return { ...step, changes };
      })
      .filter(({ changes }) => Object.keys(changes).length > 0),
    fine: row === null ? fine.filter((one) => one !== id) : fine,
  };
}

/** The row is again as in the file, also without what was done to it since the last check. */
export const undoRow = (work: Work, key: string): Work => ({
  ...work,
  undone: [...work.undone, key],
  steps: work.steps
    .map((step) => ({ ...step, changes: Object.fromEntries(Object.entries(step.changes).filter(([k]) => k !== key)) }))
    .filter(({ changes }) => Object.keys(changes).length > 0),
});

/** Takes that back. */
export const keepRow = (work: Work, key: string): Work => ({
  ...work,
  undone: work.undone.filter((one) => one !== key),
});

// ---- Editing ----

/** The row with a fix in it. */
export const withFix = (row: Texts, fix: RowFix = {}): Texts => ({
  title: fix.title ?? row.title,
  author: fix.author ?? row.author,
  publisher: fix.publisher ?? row.publisher,
  copies: fix.copies ?? row.copies,
});

/** The row as it was before what this case says about it, for a second edit. */
export const before = (row: IssueRow, { id }: Case, which: string | null, { steps }: Work) =>
  withFix(row, merge({}, steps.filter((step) => step.id !== id || step.row !== which))[rowKey(row)]);

export type Typed = Record<Field, string>;
type Edit = { problems: Partial<Typed>; fix: RowFix };

/** What was typed into the form of one row: the fields that are different from `old`, or what is wrong. */
export function readEdit(kind: Kind, old: Texts, typed: Typed): Edit {
  const problems: Partial<Typed> = {};
  const fix: RowFix = {};
  for (const field of TEXTS) {
    const text = oneLine(typed[field]);
    if (field === "title" && !text) problems.title = "Type a title, or press Cancel and then Do not import.";
    else if ([...text].length > MAX_TEXT) problems[field] = "This is too long. 1,000 characters is the most.";
    // A cell that could not be read looks empty here, so this row sends all of its texts.
    else if (text !== old[field] || kind === "text") fix[field] = text;
  }
  const copies = typed.copies.trim();
  const unread = !copies && old.copies === null && kind !== "copies";
  if (!unread) {
    const number = /^\d+$/.test(copies) ? Number(copies) : 0;
    if (number < 1 || number > MAX_COPIES) problems.copies = "Type a whole number from 1 to 1,000,000.";
    else if (number !== old.copies) fix.copies = number;
  }
  return { problems, fix };
}

const oneLine = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** The most frequent first. Rows without an author do not count. */
export function authorsOf(rows: IssueRow[]) {
  const found = new Map<string, number>();
  for (const { author } of rows) if (author) found.set(author, (found.get(author) ?? 0) + 1);
  return [...found].map(([author, number]) => ({ author, rows: number })).sort((a, b) => b.rows - a.rows);
}

/** Author and publisher for a whole series. An empty field leaves that column as it is. */
export function readSeries(rows: IssueRow[], author: string, publisher: string): Fixes | null {
  const texts = { author: oneLine(author), publisher: oneLine(publisher) };
  const fix = Object.fromEntries(Object.entries(texts).filter(([, text]) => text));
  return Object.keys(fix).length ? Object.fromEntries(rows.map((row) => [rowKey(row), fix])) : null;
}

// ---- Words ----

const NAMES = { title: "Title", author: "Author", publisher: "Publisher", copies: "Copies" };
const shown = (value: string | number | null) =>
  typeof value === "number" ? value.toLocaleString("en") : value ? `“${value}”` : "empty";

/** What a fix changes in a row: "Title becomes “Paper Lantern”." */
export const becomes = (row: Texts, fix: RowFix) =>
  differences(row, fix, ([name, , now]) => `${name} ${name === "Copies" ? "become" : "becomes"} ${now}.`);
/** What was there before: "Title was “PAPER LANTERN”." */
export const was = (row: Texts, fix: RowFix) =>
  differences(row, fix, ([name, old]) => `${name} ${name === "Copies" ? "were" : "was"} ${old}.`);

/** What was in the file before the owner changed the row. */
export function fileWords(row: ChangedRow, fix: RowFix): string {
  if (!row.text) return was(row, fix);
  // What could not be read looks empty here. The text says more about it.
  const read = Object.fromEntries(FIELDS.filter((field) => row[field]).map((field) => [field, fix[field]]));
  return [`In the file: ${row.text}`, was(row, read)].filter(Boolean).join(" ");
}

function differences(row: Texts, fix: RowFix, words: (one: [string, string, string]) => string): string {
  const now = withFix(row, fix);
  return FIELDS.filter((field) => now[field] !== row[field])
    .map((field) => words([NAMES[field], shown(row[field]), shown(now[field])]))
    .join(" ");
}

export const rowWords = ({ author, publisher, copies }: Texts) =>
  [author || "No author", publisher || "No publisher", copies && count(copies, "copy", "copies")]
    .filter(Boolean)
    .join(" · ");

/** What happens to the rest when the import is started now. */
export function restWords(cases: Case[], done: Set<string>, refused: number): string[] {
  const open = cases.filter(({ id, kind }) => !done.has(id) && !REFUSED.includes(kind)).length;
  const number = open.toLocaleString("en");
  return [
    open && `Not looked at yet: ${number} ${open === 1 ? "case. It is" : "cases. They are"} imported as in the file.`,
    refused && `${count(refused, "row", "rows")} cannot be imported. You can still import the rest.`,
  ].filter((line) => typeof line === "string");
}
