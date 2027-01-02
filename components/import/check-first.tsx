"use client";

import { Fragment, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";

import { focusIfLost } from "@/components/genres/focus";
import { singleTap } from "@/components/genres/single-tap";
import { Button } from "@/components/ui/button";
import type { Variant } from "@/components/ui/button-class";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { count } from "@/lib/batch-review";
import type { ImportBlock } from "@/lib/import";
import {
  authorsOf,
  becomes,
  before,
  callFine,
  type Case,
  change,
  decision,
  type Fixes,
  fieldsOf,
  fileWords,
  hasSuggestion,
  type IssueRow,
  type Kind,
  KINDS,
  leaveOut,
  readEdit,
  readSeries,
  REFUSED,
  type RowFix,
  rowKey,
  rowWords,
  type Seen,
  suggest,
  suggestionFor,
  type Texts,
  type Typed,
  undo,
  was,
  withFix,
  type Work,
} from "@/lib/import-check";

const AT_A_TIME = 20;
const STALE = "You took back a change here. Check again first.";

/** What a button says, and what happens then. */
type Choice = readonly [name: string, effect: string];
type GroupWords = {
  name: string;
  found: string;
  why: string;
  /** The button with the suggestion, and what the case says afterwards. */
  suggest?: Choice;
  changed?: string;
  /** Only in cases with several rows. */
  together?: Choice;
  /** "There is no mistake", for one case, afterwards, and for the whole group. */
  fine: Choice;
  isFine: string;
  allFine: (cases: string) => string;
  /** What to type, where that is not clear. Null: the rows have no buttons of their own. */
  edit?: string | null;
  /** When no button is pressed. */
  nothing: string;
};

const KEEP = {
  fine: ["Keep as it is", "There is no mistake. Nothing changes: the row is imported as in the file, and is ticked off here."],
  isFine: "Kept as it is.",
  allFine: (cases) => `Keep all ${cases} as they are`,
  nothing: "The rows are imported as they are in the file.",
} satisfies Partial<GroupWords>;
const NOT_IMPORTED = "These rows are not imported, and their books are missing in the Catalog. All other rows are imported.";
const LEAVE_OUT: Choice = [
  "Do not import",
  "Skips this row: no book and no copies come from it. It stays in your Excel file.",
];
const KEEP_FIRST = "Import only the first row";

const WORDS: Record<Kind, GroupWords> = {
  title: {
    ...KEEP,
    name: "No title",
    found: "Rows with an empty title.",
    why: "A book cannot be saved without a title.",
    edit: "Type the title. Then the row is imported.",
    nothing: NOT_IMPORTED,
  },
  text: {
    ...KEEP,
    name: "Not a text",
    found: "A date, an Excel error such as #N/A, or a very long text, where a title, an author or a publisher should be.",
    why: "Excel can turn a title such as “July 4” into a date. Then the real title is no longer in the file.",
    suggest: ["Use suggestion", "Writes the date in words again. Check that this is the real title."],
    edit: "Type the right text. Then the row is imported.",
    nothing: NOT_IMPORTED,
  },
  copies: {
    ...KEEP,
    name: "Copies not clear",
    found: "The number of copies is not a whole number, for example “Vol. 2”.",
    why: "The app would have to guess how many copies you have, and your total would be wrong.",
    suggest: [
      "Use suggestion",
      "Takes “Vol. 2” as the volume: it moves to the end of the title, and the row counts as 1 copy.",
    ],
    edit: "Type the number of copies. Then the row is imported.",
    nothing: NOT_IMPORTED,
  },
  pasted: {
    name: "Pasted twice",
    found: "Three or more rows that repeat earlier rows, in the same order.",
    why: "Probably a part of the sheet was pasted a second time. Then those copies are counted twice.",
    suggest: [
      "Do not import the repeats",
      "Only the earlier rows are imported. No book is lost, and its copies are counted once.",
    ],
    changed: "The repeats are not imported.",
    fine: [
      "Import them too",
      "For when you really have these copies. Each book is still saved once, with the copies of both rows added up.",
    ],
    isFine: "They are imported too. Their copies are added up.",
    allFine: (cases) => `Import all ${cases} too`,
    edit: null,
    nothing: "The same as “Import them too”.",
  },
  series: {
    ...KEEP,
    name: "Mixed-up series",
    found:
      "One series with several authors, such as “Copper Kite 1” to “Copper Kite 9”. Below it, single books by the same authors.",
    why: "Probably only the titles were sorted in Excel. Then the authors stand beside the wrong books, and the app cannot know which author is right.",
    together: [
      "Use for all rows",
      "Every row of the series gets the author and the publisher that you choose. Titles and copies stay.",
    ],
    changed: "Used for the whole series.",
    fine: ["The authors are right", "Nothing changes: the rows are imported as in the file, and are ticked off here."],
    isFine: "The authors are right.",
    allFine: (cases) => `The authors are right in all ${cases}`,
    nothing: "The books are imported with the authors in the file, also where those are wrong.",
  },
  alike: {
    name: "Nearly the same book",
    found: "The same title, but the author or the publisher is missing in one row, or is written in another way.",
    why: "Rows are one book only when title, author and publisher are the same. So one typing mistake gives you two books, with the copies split between them.",
    suggest: [
      "Make one book",
      "All rows get the most complete author and publisher of these rows. They become one book, with the copies added up.",
    ],
    changed: "They become one book.",
    fine: ["Keep apart", "For when they really are different books. Nothing changes: each one is saved as its own book."],
    isFine: "They stay different books.",
    allFine: (cases) => `Keep all ${cases} apart`,
    edit: "Changes only this row. To make one book yourself, type the same author and publisher in the rows.",
    nothing: "The same as “Keep apart”.",
  },
  repeated: {
    name: "Repeated books",
    found: "The same title, author and publisher in several rows.",
    why: "This can be right: two rows for two copies. Or one copy was written down twice, and then your total is too high.",
    fine: ["Add them up", "One book with the copies of all rows together. No copy is lost."],
    isFine: "The copies are added up.",
    allFine: (cases) => `Add up all ${cases}`,
    together: [KEEP_FIRST, "One book with the copies of its first row. The copies in the other rows are not counted."],
    changed: "Only the first row is imported.",
    nothing: "The same as “Add them up”.",
  },
  marks: {
    ...KEEP,
    name: "Strange signs",
    found: "A sign such as * or _, damaged letters, or a title without any letter.",
    why: "It is probably a typing mistake. It would show in the Catalog, and a later scan of the same book would not find it.",
    suggest: ["Use suggestion", "Takes out the sign or repairs the letters: “Paper* Lantern” becomes “Paper Lantern”."],
    fine: ["Keep as it is", "For a title that is right, such as “1984”. Nothing changes, and the row is ticked off here."],
  },
  capitals: {
    ...KEEP,
    name: "Capital letters",
    found: "A title or an author all in capitals, or a title without any capital.",
    why: "This is only about how the book looks in the Catalog. Searching and counting work the same.",
    suggest: [
      "Use suggestion",
      "“PAPER LANTERN” becomes “Paper Lantern”. Look for short forms first: “NASA” becomes “Nasa”. Use Edit for those.",
    ],
  },
  many: {
    ...KEEP,
    name: "Many copies",
    found: "20 copies or more in one row.",
    why: "It can be right, or a typing mistake such as 22 for 2. It changes your total number of copies.",
    edit: "Type the right number of copies.",
  },
  author: {
    ...KEEP,
    name: "No author",
    found: "Rows without an author.",
    why: "The book can be imported. But two different books with the same title and no author can become one book.",
    edit: "Type the author, if you know it.",
    nothing: "The books are imported without an author. You can add it later in the Catalog.",
  },
};

type Props = {
  cases: Case[];
  seen: Seen;
  blocks: ImportBlock[];
  work: Work;
  /** Something is running, or an import may have worked already. */
  locked: boolean;
  onChange: (work: Work) => void;
};
type Shared = Omit<Props, "cases">;

/** What looks wrong in the file, one closed group for each kind. */
export function CheckFirst({ cases, ...shared }: Props) {
  const groups = useMemo(() => {
    const found = new Map(KINDS.map((kind) => [kind, cases.filter((one) => one.kind === kind)]));
    // First the series itself, then the single books that may have got one of its authors.
    found.get("series")!.sort((a, b) => b.rows.length - a.rows.length);
    return found;
  }, [cases]);
  return (
    <section aria-labelledby="check-first" className="grid gap-2">
      <h3 id="check-first" tabIndex={-1} className="font-semibold">
        Check these first
      </h3>
      <p className="text-sm text-muted">
        Open a line to see what was found, why it matters and what each button does. Your Excel file is never changed,
        every button has an Undo, and no book is saved before you press Import. You can also leave all of this: nothing
        here stops the import.
      </p>
      {KINDS.map((kind) => {
        const own = groups.get(kind)!;
        return own.length > 0 && <Group key={kind} kind={kind} cases={own} {...shared} />;
      })}
    </section>
  );
}

function Group({ kind, cases, ...shared }: Shared & { kind: Kind; cases: Case[] }) {
  const { seen, work, locked, onChange } = shared;
  const [open, setOpen] = useState(false);
  /** The last press of a button for the whole group, as long as nothing else was done since. */
  const [press, setPress] = useState<{ before: Work; after: Work; words: string } | null>(null);
  const { name, allFine } = WORDS[kind];
  const left = cases.filter(({ id }) => !seen.done.has(id));
  const suggested = left.filter((one) => hasSuggestion(one, seen.typed));
  const justDone = press?.after === work ? press : null;

  function all(after: Work, words: string) {
    setPress({ before: work, after, words });
    onChange(after);
  }

  return (
    <details
      // Typed text that was not used yet stays in the closed group, and the dialog asks about it.
      onToggle={({ currentTarget }) =>
        setOpen(currentTarget.open || !!currentTarget.querySelector("form[data-unfinished]"))
      }
      className={`rounded-2xl border px-3 ${left.length ? "border-warn/30" : "border-line"}`}
    >
      <summary className="min-h-11 cursor-pointer py-3 wrap-anywhere">
        <span className="font-medium">{name}</span>{" "}
        <span className={`inline-flex items-center gap-1 text-sm ${left.length ? "text-warn" : "text-green"}`}>
          <Icon name={left.length ? "warning" : "check"} className="size-4" />
          {left.length ? `${left.length.toLocaleString("en")} to check` : "Done"}
        </span>
      </summary>
      {open && (
        <div className="grid gap-3 pb-3">
          <Explain kind={kind} cases={cases} />
          {justDone && <Done>{justDone.words}</Done>}
          <Actions locked={locked} onUndo={justDone ? () => onChange(justDone.before) : undefined} undoWords="Undo all">
            {suggested.length > 1 && (
              <Press
                locked={locked}
                onPress={() => all(suggest(work, suggested, seen.typed), "All suggestions are used.")}
              >
                {`Use all ${suggested.length.toLocaleString("en")} suggestions`}
              </Press>
            )}
            {left.length > 1 && !REFUSED.includes(kind) && (
              <Press locked={locked} onPress={() => all(callFine(work, left), "Done. You can still change single ones.")}>
                {allFine(left.length.toLocaleString("en"))}
              </Press>
            )}
          </Actions>
          <Some items={cases}>{(one) => <CaseCard key={one.id} one={one} {...shared} />}</Some>
        </div>
      )}
    </details>
  );
}

/** Cause and effect: what was found, why it matters, and what each button does. */
function Explain({ kind, cases }: { kind: Kind; cases: Case[] }) {
  const { found, why, suggest: offer, together, fine, edit, nothing } = WORDS[kind];
  const buttons = [
    cases.some(({ rows }) => rows.some(({ fix }) => fix)) && offer,
    cases.filter(({ rows }) => rows.some(({ fix }) => fix)).length > 1 &&
      (["Use all suggestions", `The same as “${offer?.[0]}” in every case that has a suggestion.`] as const),
    !REFUSED.includes(kind) && fine,
    cases.some(({ rows }) => rows.length > 1) && together,
    edit !== null && (["Edit", edit ?? "Type the right words or numbers yourself. Only this row changes."] as const),
    edit !== null && LEAVE_OUT,
    ["If you skip this", nothing] as const,
  ].filter((one) => !!one);
  return (
    <div className="grid gap-3 rounded-xl bg-tint p-3 text-sm wrap-anywhere">
      <p>
        <span className="font-medium">What was found:</span> {found}
      </p>
      <p>
        <span className="font-medium">Why it matters:</span> {why}
      </p>
      <div>
        <p className="font-medium">What each button does:</p>
        <dl className="mt-1 grid gap-x-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-y-1">
          {buttons.map(([name, effect]) => (
            <Fragment key={name}>
              <dt className="mt-1 font-medium text-green-dark sm:mt-0">{name}</dt>
              <dd>{effect}</dd>
            </Fragment>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** 20 items, and **Show more**. Each item has its own `key`. */
export function Some<T>({ items, children }: { items: T[]; children: (item: T) => ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(AT_A_TIME);
  const first = useRef(0);
  useEffect(() => {
    if (first.current) (list.current!.children[first.current] as HTMLElement | undefined)?.focus();
  }, [shown]);
  const rest = items.length - shown;
  return (
    <>
      <div ref={list} className="grid gap-3">
        {items.slice(0, shown).map(children)}
      </div>
      {rest > 0 && (
        <Button
          variant="secondary"
          onClick={(event) =>
            singleTap(event, () => {
              first.current = shown;
              setShown(shown + AT_A_TIME);
            })
          }
        >
          {`Show more (${rest.toLocaleString("en")} left)`}
        </Button>
      )}
    </>
  );
}

export const CARD = "grid min-w-0 gap-2 rounded-xl border border-line p-3";

function CaseCard({ one, ...shared }: Shared & { one: Case }) {
  const { seen, work, locked, onChange } = shared;
  const { kind, rows } = one;
  const stale = seen.stale.has(one.id);
  const text = stale ? STALE : one.text;
  const said = decision(one, work);
  const words = WORDS[kind];
  const head = useId();

  const set = (changes: Fixes) => onChange(change(work, one, null, changes));
  const fine = !REFUSED.includes(kind) && (
    <Press locked={locked} onPress={() => onChange(callFine(work, [one]))}>
      {words.fine[0]}
    </Press>
  );
  const single = rows.length === 1;
  // For one row the card shows what is replaced, also when it was typed.
  const kept = single ? new Set<string>() : seen.typed;
  const suggestion = (single ? offerFor(rows[0], seen) : hasSuggestion(one, kept)) && (
    <Press locked={locked} variant="primary" onPress={() => onChange(suggest(work, [one], kept))}>
      {words.suggest?.[0]}
    </Press>
  );
  const typedToo =
    kind === "alike" &&
    rows.some((row) => fieldsOf({ [rowKey(row)]: row.fix ?? {} }).some((field) => seen.typed.has(field)));
  const isFine = said === "fine" && words.isFine;

  if (single) {
    return (
      <RowCard one={one} row={rows[0]} which={null} {...shared} className={CARD} {...{ text, isFine }} fixed={stale}>
        {suggestion}
        {fine}
      </RowCard>
    );
  }
  return (
    <div role="group" aria-labelledby={head} tabIndex={-1} className={CARD}>
      <p id={head} className="font-medium wrap-anywhere">
        {kind === "pasted" ? one.text : rows[0].title}
        {kind === "series" && ` and ${count(rows.length - 1, "more row")}`}
      </p>
      {(stale || (kind !== "pasted" && text && !said)) && <p className="text-sm">{text}</p>}
      {kind === "series" && !said && (
        <SeriesForm
          rows={rows}
          locked={locked || stale}
          onUse={(changes) => onChange(change(work, one, null, changes, fieldsOf(changes)))}
        />
      )}
      {said && (
        <Done>{isFine || (typedToo ? "Done. What you typed yourself stays as it is." : words.changed)}</Done>
      )}
      <Actions locked={locked || stale} onUndo={said ? () => onChange(undo(work, one, null)) : undefined}>
        {suggestion}
        {fine}
        {kind === "repeated" && (
          <Press locked={locked} onPress={() => set(leaveOut(rows.slice(1)))}>
            {KEEP_FIRST}
          </Press>
        )}
      </Actions>
      <Some items={rows}>
        {(row) => (
          <RowCard
            key={rowKey(row)}
            one={one}
            row={row}
            which={rowKey(row)}
            {...shared}
            className="grid min-w-0 gap-2 border-t border-line pt-3"
            fixed={kind === "pasted" || said === "fine" || stale}
            heading={kind === "alike" || kind === "repeated" ? rows[0].title : undefined}
          />
        )}
      </Some>
    </div>
  );
}

type RowProps = Shared & {
  one: Case;
  row: IssueRow;
  /** The row's key, or null when it is the whole case. */
  which: string | null;
  className: string;
  text?: string;
  /** The words, when the whole case is fine. */
  isFine?: string | false;
  /** The title above all rows of the case. It is not repeated in each row. */
  heading?: string;
  /** Only shown: this row has no buttons of its own. */
  fixed?: boolean;
  /** Buttons before **Edit** and **Do not import**. */
  children?: ReactNode;
};

/** What a suggestion would change in the row as it is now. `keep`: typed fields stay. */
function offerFor(row: IssueRow, { changes, typed }: Seen, keep = false): string {
  const fix = keep ? suggestionFor(row, typed) : row.fix;
  return fix ? becomes(withFix(row, changes[rowKey(row)]), fix) : "";
}

/** Where to find the row in Excel. */
export function whereWords({ block, row }: IssueRow, blocks: ImportBlock[]) {
  const [tab, name] = [blocks[block].tab.trim(), blocks[block].heading.trim()];
  return `Row ${row} of ${name}${tab === name ? "" : `, tab ${tab}`}`;
}

function RowCard(props: RowProps) {
  const { one, row, which, className, text, isFine, heading, fixed, children } = props;
  const { seen, work, blocks, locked, onChange } = props;
  const [editing, setEditing] = useState(false);
  const title = useId();
  const place = useId();
  const editId = useId();
  const key = rowKey(row);
  const set = (changes: Fixes, typed?: string[]) => onChange(change(work, one, which, changes, typed));

  const fix = seen.changes[key];
  const now = withFix(row, fix);
  const own = work.steps.some((step) => step.id === one.id && step.row === which);
  /** Left out by a button of the case around it, which then has the **Undo**. */
  const byCase = which !== null && !!fix?.skip && decision(one, work) === "changed";
  const settled = !!isFine || !!fix?.skip || own;
  const changes =
    fix && (REFUSED.includes(one.kind) ? fileWords({ ...row, fix, text: one.text }, fix) : was(row, fix));
  const done = isFine || (fix?.skip ? one.kind !== "pasted" && "Not imported." : changes && `Changed. ${changes}`);
  const offer = !settled && !decision(one, work) && offerFor(row, seen, which !== null);
  const old = before(row, one, which, work);

  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) focusIfLost(editId);
    wasEditing.current = editing;
  }, [editing, editId]);

  const edit = (
    <Press id={editId} locked={locked} variant="plain" onPress={() => setEditing(true)}>
      Edit
    </Press>
  );
  return (
    <div role="group" aria-labelledby={`${title} ${place}`} tabIndex={-1} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-60 gap-2">
          <div className={fix?.skip ? "text-muted" : ""}>
            <p id={title} className={now.title === heading ? "sr-only" : "font-medium wrap-anywhere"}>
              {now.title || "No title"}
            </p>
            <p className="text-sm wrap-anywhere">{rowWords(now)}</p>
            <p id={place} className="text-sm wrap-anywhere text-muted">
              {whereWords(row, blocks)}
            </p>
          </div>
          {text && !settled && <p className="text-sm wrap-anywhere">{text}</p>}
          {offer && (
            <p className="rounded-lg bg-tint px-3 py-2 text-sm wrap-anywhere text-green-dark">
              <span className="font-medium">Suggestion:</span> {offer}
            </p>
          )}
          {done && <Done>{done}</Done>}
        </div>
        {!editing && !fixed && !byCase && (
          <Actions
            locked={locked}
            onUndo={settled ? () => onChange(undo(work, one, which)) : undefined}
            beside={!isFine && !fix?.skip && edit}
          >
            {children}
            {edit}
            <Press locked={locked} variant="plain" onPress={() => set(leaveOut([row]))}>
              {LEAVE_OUT[0]}
            </Press>
          </Actions>
        )}
      </div>
      {editing && !work.undone.includes(key) && (
        <EditForm
          kind={one.kind}
          old={old}
          now={now}
          locked={locked}
          onCancel={() => setEditing(false)}
          onDone={(typed) => {
            setEditing(false);
            const next = { [key]: typed };
            // A row that could not be read sends all its texts, also those that are as before.
            const before = fieldsOf(next).filter((field) => seen.typed.has(field));
            if (Object.keys(typed).length) set(next, [...before, ...fieldsOf(next, old)]);
          }}
        />
      )}
    </div>
  );
}

/** What was done, with an icon, because colour is never the only sign. */
export const Done = ({ children }: { children: ReactNode }) => (
  <p className="flex items-start gap-2 text-sm font-medium text-green">
    <Icon name="check" className="mt-0.5 size-4" />
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </p>
);

type PressProps = { id?: string; locked: boolean; variant?: Variant; onPress: () => void; children: ReactNode };

/** One press counts once: the list moves, and the second tap would land on another button. */
export const Press = ({ locked, variant = "secondary", onPress, ...props }: PressProps) => (
  <Button {...props} variant={variant} disabled={locked} onClick={(event) => singleTap(event, onPress)} />
);

type ActionsProps = {
  locked: boolean;
  /** Only when something was done. Then the buttons make place for **Undo**. */
  onUndo?: () => void;
  undoWords?: string;
  /** Beside **Undo**. */
  beside?: ReactNode;
  children: ReactNode;
};

export function Actions({ locked, onUndo, undoWords = "Undo", beside, children }: ActionsProps) {
  const box = useRef<HTMLDivElement>(null);
  const done = !!onUndo;
  const wasDone = useRef(done);
  // The button that had the focus is gone.
  useEffect(() => {
    if (wasDone.current === done) return;
    wasDone.current = done;
    if (document.activeElement === document.body) box.current!.querySelector("button")?.focus();
  }, [done]);
  return (
    <div ref={box} className="flex flex-wrap gap-2 empty:hidden">
      {onUndo ? (
        <>
          <Press locked={locked} onPress={onUndo}>
            {undoWords}
          </Press>
          {beside}
        </>
      ) : (
        children
      )}
    </div>
  );
}

const LABELS = [
  ["title", "Title"],
  ["author", "Author"],
  ["publisher", "Publisher"],
  ["copies", "Copies"],
] as const;
/** The field that is probably wrong has the focus first. */
const START: Partial<Record<Kind, keyof Typed>> = {
  copies: "copies",
  many: "copies",
  author: "author",
  series: "author",
};

type EditProps = {
  kind: Kind;
  /** Before this case changed it. */
  old: Texts;
  now: Texts;
  locked: boolean;
  onDone: (fix: RowFix) => void;
  onCancel: () => void;
};

/** What was typed stays in here until **Done**, so typing is fast with thousands of rows too. */
function EditForm({ kind, old, now, locked, onDone, onCancel }: EditProps) {
  const form = useRef<HTMLFormElement>(null);
  const [start] = useState<Typed>({ ...now, copies: `${now.copies ?? ""}` });
  const [typed, setTyped] = useState(start);
  const [problems, setProblems] = useState<Partial<Typed>>({});
  useEffect(() => {
    form.current!.querySelector<HTMLInputElement>(`[name="${START[kind] ?? "title"}"]`)!.focus();
  }, [kind]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    const { problems: found, fix } = readEdit(kind, old, typed);
    setProblems(found);
    const wrong = LABELS.find(([field]) => found[field]);
    if (wrong) form.current!.querySelector<HTMLInputElement>(`[name="${wrong[0]}"]`)!.focus();
    else onDone(fix);
  }

  const typing = LABELS.some(([field]) => typed[field] !== start[field]);
  return (
    <form
      ref={form}
      noValidate
      data-unfinished={typing ? "Press Done or Cancel first." : undefined}
      onSubmit={submit}
      // With typed text Escape is for the dialog, which asks first.
      onKeyDown={typing ? undefined : onEscape(onCancel)}
      className="grid gap-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {LABELS.map(([field, label]) => (
          <Field
            key={field}
            label={label}
            error={problems[field]}
            hint={field === "copies" && old.copies === null && kind !== "copies" ? "Empty: as in the file." : undefined}
          >
            {(props) => (
              <input
                {...props}
                name={field}
                className={`${props.className} scroll-mb-40`}
                inputMode={field === "copies" ? "numeric" : undefined}
                autoComplete="off"
                value={typed[field]}
                onChange={(event) => setTyped({ ...typed, [field]: event.target.value })}
              />
            )}
          </Field>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={locked}>
          Done
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Otherwise Escape closes the whole dialog. */
const onEscape = (cancel: () => void) => (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  cancel();
};

type SeriesProps = { rows: IssueRow[]; locked: boolean; onUse: (changes: Fixes) => void };

const MOST = 5;

/** Author and publisher once for the whole series. */
function SeriesForm({ rows, locked, onUse }: SeriesProps) {
  const [author, setAuthor] = useState("");
  const [publisher, setPublisher] = useState("");
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const found = authorsOf(rows);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    const changes = readSeries(rows, author, publisher);
    if (changes) return onUse(changes);
    setProblem("Type an author or a publisher.");
    input.current!.focus();
  }

  return (
    <form
      noValidate
      data-unfinished={author || publisher ? "Press “Use for all” first, or empty these fields." : undefined}
      onSubmit={submit}
      className="grid gap-3 rounded-xl bg-tint p-3"
    >
      <div role="group" aria-label="Authors in the file" className="grid gap-1">
        <p className="text-sm">In the file. Press one to use it:</p>
        <div className="flex flex-wrap gap-2">
          {found.slice(0, MOST).map((one) => (
            <Button
              key={one.author}
              variant="secondary"
              className="max-w-full wrap-anywhere"
              onClick={() => {
                setAuthor(one.author);
                setProblem("");
              }}
            >
              {`${one.author} (${count(one.rows, "row")})`}
            </Button>
          ))}
        </div>
        {found.length > MOST && <p className="text-sm">{`And ${found.length - MOST} more.`}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Author of the whole series" error={problem}>
          {(props) => (
            <input
              {...props}
              ref={input}
              className={`${props.className} scroll-mb-40`}
              autoComplete="off"
              maxLength={1000}
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
            />
          )}
        </Field>
        <Field label="Publisher" hint="Empty: stays as it is.">
          {(props) => (
            <input
              {...props}
              className={`${props.className} scroll-mb-40`}
              autoComplete="off"
              maxLength={1000}
              value={publisher}
              onChange={(event) => setPublisher(event.target.value)}
            />
          )}
        </Field>
      </div>
      <Button type="submit" disabled={locked} className="justify-self-start">
        {`Use for all ${rows.length} rows`}
      </Button>
    </form>
  );
}
