"use client";

import { type ChangeEvent, type ReactNode, type Ref, useRef, useState } from "react";

import { Photo } from "@/components/review/photo";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import type { Row } from "@/lib/batch";
import { count, isBlank, MAX_COPIES, notes, type ReviewAction, type Twin } from "@/lib/batch-review";
import { PHOTO_TYPES } from "@/lib/images";
import type { Genre } from "@/lib/types";

/** The columns of the list on wide screens, for its header too. */
export const COLUMNS =
  "@4xl:grid-cols-[4.5rem_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_6.5rem] @4xl:gap-x-2";

const TEXTS = [
  ["title", "Title"],
  ["author", "Author"],
  ["publisher", "Publisher"],
] as const;
const MAX_TEXT = 1000;

type Props = {
  row: Row;
  number: number;
  twin: Twin | undefined;
  /** Null until the list has been loaded. */
  genres: Genre[] | null;
  /** A save is not finished: everything can be read, and nothing changed. */
  locked: boolean;
  /** Something is running: this row is asked about, or only the AI buttons wait. */
  busy: { words: string; wait?: number | null } | null;
  waiting: boolean;
  act: (action: ReviewAction) => void;
  onSort: () => unknown;
  onRetake: (photo: File) => unknown;
  ref: Ref<HTMLDivElement>;
};

/** A card on phones. On wide screens one line of the list, with its actions below. */
export function ReviewRow({ row, number, twin, genres, locked, busy, waiting, act, onSort, onRetake, ref }: Props) {
  const { id } = row;
  const note = notes(row);
  const off = locked || !!busy;
  const skipped = row.action === "skip";
  const attention = !skipped && (Object.values(note).some(Boolean) || (!!twin && !row.action));
  const file = useRef<HTMLInputElement>(null);

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const [photo] = event.target.files ?? [];
    event.target.value = ""; // So that the same photo can be chosen again.
    if (photo) onRetake(photo);
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`Row ${number}`}
      tabIndex={-1}
      className={
        "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 rounded-2xl border bg-paper p-3 focus:outline-2 " +
        `focus:outline-offset-2 focus:outline-green-dark ${COLUMNS} ${attention ? "border-warn" : "border-line"}`
      }
    >
      {note.row && !skipped && (
        <div className="col-span-full">
          <Remark>{note.row}</Remark>
        </div>
      )}
      <div className="grid content-start gap-1 @4xl:row-span-2">
        <Photo coverId={row.coverId} row={number} />
        <p className="text-center text-sm text-muted">Row {number}</p>
      </div>
      <div className="grid content-start gap-3 @4xl:contents">
        {TEXTS.map(([field, label]) => (
          <Field key={field} label={label} check={skipped ? undefined : note[field]}>
            {(props) => (
              <input
                {...props}
                className={`${props.className} ${CONTROL}`}
                type="text"
                autoComplete="off"
                maxLength={MAX_TEXT}
                disabled={off}
                value={row[field]}
                onChange={(event) => act({ type: "review/edit", id, changes: { [field]: event.target.value } })}
              />
            )}
          </Field>
        ))}
        <GenreFields row={row} genres={genres} off={off} check={skipped ? undefined : note.genre} act={act} />
        <Copies row={row} off={off} error={skipped ? undefined : note.copies} act={act} />
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-x-4 gap-y-2 @4xl:col-start-2">
        <div className="grid min-w-0 flex-1 basis-64 gap-2">
          {twin && <Decision row={row} twin={twin} off={off} act={act} />}
          {busy && (
            <p className="text-sm font-medium text-green">
              {busy.words}
              {!!busy.wait && ` The AI is busy: ${busy.wait} s.`}
            </p>
          )}
        </div>
        {!locked && (
          <div className="-ml-4 flex flex-wrap @4xl:ml-0">
            <Button variant="plain" disabled={waiting || isBlank(row.title)} onClick={onSort}>
              Re-sort
            </Button>
            <Button variant="plain" disabled={waiting} onClick={() => file.current?.click()}>
              Retake
            </Button>
            <input
              ref={file}
              type="file"
              accept={PHOTO_TYPES}
              aria-label={`New photo of row ${number}`}
              hidden
              onChange={pick}
            />
            <Button variant="plain" disabled={!!busy} onClick={() => act({ type: "review/remove", id })}>
              Remove
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

const CONTROL =
  "scroll-mb-48 text-ellipsis disabled:bg-background disabled:text-muted @4xl:px-2 @4xl:text-sm";

/** Words with an icon, because colour is never the only sign. */
const Remark = ({ children }: { children: ReactNode }) => (
  <p className="flex items-center gap-2 text-sm font-medium text-warn">
    <Icon name="warning" className="size-4" />
    <span className="min-w-0">{children}</span>
  </p>
);

type PartProps = Pick<Props, "row" | "act"> & { off: boolean };

function GenreFields({ row, genres, off, check, act }: PartProps & { genres: Genre[] | null; check?: string }) {
  const { id, match, subgenreId } = row;
  const [picked, setPicked] = useState("");
  // A Book of the Catalog keeps its genre, also when the list does not know it yet.
  const list = match ? [{ id: "", name: match.genre, subgenres: [{ id: "", name: match.subgenre }] }] : (genres ?? []);
  const genre = match
    ? list[0]
    : (list.find((one) => one.subgenres.some((sub) => sub.id === subgenreId)) ??
      list.find((one) => one.id === picked && !subgenreId));
  const noSubgenre = genre && !match && !subgenreId;

  return (
    <>
      <Field label="Genre" check={noSubgenre ? undefined : check}>
        {(props) => (
          <select
            {...props}
            className={`${props.className} ${CONTROL}`}
            disabled={off || !!match || !genres}
            value={genre?.id ?? ""}
            onChange={(event) => {
              setPicked(event.target.value);
              act({ type: "review/genre", id, subgenreId: null });
            }}
          >
            {!genre && <option value="">{genres ? "Choose…" : "Loading…"}</option>}
            {list.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Sub-genre" check={noSubgenre && check ? "Choose a sub-genre" : undefined}>
        {(props) => (
          <select
            {...props}
            className={`${props.className} ${CONTROL}`}
            disabled={off || !!match || !genre}
            value={match ? "" : (subgenreId ?? "")}
            onChange={(event) => act({ type: "review/genre", id, subgenreId: event.target.value })}
          >
            {(!genre || noSubgenre) && <option value="">{genre ? "Choose…" : "Choose a genre first"}</option>}
            {genre?.subgenres.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        )}
      </Field>
    </>
  );
}

function Copies({ row, off, error, act }: PartProps & { error?: string }) {
  // The text itself, because "" and "1.5" are no numbers of copies.
  const [text, setText] = useState(row.copies ? `${row.copies}` : "");
  return (
    <Field label="Copies" error={error} className="max-w-32">
      {(props) => (
        <input
          {...props}
          className={`${props.className} ${CONTROL}`}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          disabled={off}
          value={text}
          onChange={({ target }) => {
            const typed = target.value.trim();
            setText(target.value);
            const copies = /^\d+$/.test(typed) && Number(typed) <= MAX_COPIES ? Number(typed) : 0;
            act({ type: "review/copies", id: row.id, copies });
          }}
        />
      )}
    </Field>
  );
}

const CHOICES = [
  ["add_copy", "Add copy"],
  ["skip", "Skip"],
] as const;

/** Nothing is chosen in advance. */
function Decision({ row, twin, off, act }: PartProps & { twin: Twin }) {
  const what =
    "book" in twin ? `Already in the Catalog, ${count(twin.book.copies, "copy", "copies")}` : `Same as row ${twin.row}`;
  return (
    <div role="group" aria-label={what} className="flex flex-wrap items-center gap-2">
      <Remark>{what}</Remark>
      {CHOICES.map(([action, label]) => (
        <Button
          key={action}
          variant="secondary"
          aria-pressed={row.action === action}
          disabled={off}
          onClick={() => act({ type: "review/decide", id: row.id, action })}
          className="aria-pressed:border-green aria-pressed:bg-tint"
        >
          {row.action === action && <Icon name="check" className="size-4" />}
          {label}
        </Button>
      ))}
      <p className="text-sm text-muted">
        {row.action === null ? "Choose one." : row.action === "skip" ? "This row will not be saved." : null}
      </p>
    </div>
  );
}
