"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { LargePhotos } from "@/components/catalog/book-photos";
import type { PhotoLinks } from "@/components/catalog/use-photos";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { ErrorNotice, Notice } from "@/components/ui/notice";
import type { CatalogSource } from "@/lib/catalog-source";
import { ApiError, toApiError } from "@/lib/errors";
import { useMessages } from "@/lib/messages";
import { removePhotos } from "@/lib/photos";
import { useTaxonomy } from "@/lib/taxonomy";
import type { Book, BookChanges } from "@/lib/types";

const TEXTS = [
  { name: "title", label: "Title" },
  { name: "author", label: "Author" },
  { name: "publisher", label: "Publisher" },
] as const;
const MAX_TEXT = 1000;
const MAX_COPIES = 1_000_000;

export const copiesOf = (count: number) => (count === 1 ? "1 copy" : `${count.toLocaleString("en")} copies`);

/** As typed: `copies` is text until it is sent. */
type Form = Record<"title" | "author" | "publisher" | "copies" | "subgenre_id", string>;
type Problems = Partial<Record<keyof Form, string>>;

/** What is different from the Book, and what is wrong with it. An untouched field is neither. */
function compare(book: Book, form: Form): { changes: BookChanges; problems: Problems } {
  const changes: BookChanges = {};
  const problems: Problems = {};
  for (const { name } of TEXTS) {
    const text = form[name].normalize("NFC").trim();
    if (text === book[name]) continue;
    changes[name] = text;
    const length = [...text].length; // As the server counts: an emoji is one.
    if (length > MAX_TEXT) problems[name] = `At most 1,000 characters. This has ${length.toLocaleString("en")}.`;
  }
  if (changes.title === "") problems.title = "Enter a title.";
  const copies = form.copies.trim();
  if (copies !== String(book.copies)) {
    const count = /^\d+$/.test(copies) ? Number(copies) : 0;
    if (count < 1 || count > MAX_COPIES) problems.copies = "Enter a whole number from 1 to 1,000,000.";
    else if (count !== book.copies) changes.copies = count;
  }
  if (form.subgenre_id !== book.subgenre_id) changes.subgenre_id = form.subgenre_id;
  return { changes, problems };
}

type Props = {
  book: Book;
  source: CatalogSource;
  photos: PhotoLinks;
  onClose: () => void;
  /** The Catalog is different now, as `message` says. May come after `onClose`. */
  onChanged: (message: string) => void;
};

/** All fields of one Book, with **Save** and **Delete**. */
export function BookDialog({ book, source, photos, onClose, onChanged }: Props) {
  const { genres, reload: reloadGenres } = useTaxonomy();
  const { showError } = useMessages();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [form, setForm] = useState<Form>({
    title: book.title,
    author: book.author,
    publisher: book.publisher,
    copies: String(book.copies),
    subgenre_id: book.subgenre_id,
  });
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notRemoved, setNotRemoved] = useState<ApiError | null>(null);

  // A request can end after the dialog is gone.
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => void (closed.current = true);
  }, []);

  const { changes, problems } = compare(book, form);
  const shown = tried ? problems : {};
  const set = (name: keyof Form, value: string) => !saving && setForm((now) => ({ ...now, [name]: value }));

  /**
   * Sends one change. Throws an ApiError that this dialog then shows. When it was closed in the meantime, the error
   * is told at the top of the page instead.
   */
  async function send(work: () => Promise<unknown>, done: string, gone = "This book was deleted."): Promise<void> {
    // The same Book may be open again by now: that dialog, with what was typed there, is left alone.
    const finish = (message: string) => {
      if (!closed.current) onClose();
      onChanged(message);
    };
    try {
      await work();
    } catch (reason) {
      const error = toApiError(reason);
      if (error.code === "not_found") return finish(gone);
      if (!closed.current) throw error;
      if (error.code !== "duplicate") return showError(error, () => send(work, done, gone));
      return showError(new ApiError("invalid_input", "Your changes were not saved: this book is already in the Catalog."));
    }
    finish(done);
  }

  async function save() {
    setTried(true);
    const wrong = [...TEXTS.map(({ name }) => name), "copies" as const].find((name) => problems[name]);
    if (wrong) return (formRef.current!.elements.namedItem(wrong) as HTMLElement).focus();
    if (Object.keys(changes).length === 0) return onClose();
    setSaving(true);
    try {
      // The server says `not_found` for a missing genre too, and not which of the two it was.
      if (!changes.subgenre_id) await send(() => source.edit(book.id, changes), "Your changes are saved.");
      else {
        const edit = () =>
          source.edit(book.id, changes).catch((error) => {
            if (toApiError(error).code === "not_found") reloadGenres().catch(() => {});
            throw error;
          });
        await send(edit, "Your changes are saved.", "This book or its new genre was deleted.");
      }
    } catch (error) {
      setFailed(error as ApiError);
      throw error;
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setRemoving(true);
    const drop = () => void removePhotos(book.photos);
    const removal = () =>
      source.remove(book.id).then(drop, (error) => {
        if (toApiError(error).code === "not_found") drop(); // Maybe by an earlier try, whose answer was lost.
        throw error;
      });
    try {
      await send(removal, "The book is deleted.");
    } catch (error) {
      setNotRemoved(error as ApiError);
      setAsking(true); // Whoever closed the question while it was being sent sees it again, with the error.
      throw error;
    } finally {
      setRemoving(false);
    }
  }

  function closeQuestion() {
    setAsking(false);
    setNotRemoved(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || removing) return;
    setFailed(null);
    save().catch(() => {}); // It is in `failed`.
  }

  const inList = genres?.some(({ subgenres }) => subgenres.some(({ id }) => id === book.subgenre_id));
  return (
    <>
      <Dialog open onClose={onClose} title="Edit book">
        <div className="grid gap-4">
          {book.photos.length > 0 && <LargePhotos paths={book.photos} photos={photos} />}
          <form id={formId} ref={formRef} noValidate onSubmit={submit} className="grid gap-4">
            {TEXTS.map(({ name, label }) => (
              <Field key={name} label={label} error={shown[name]}>
                {(props) => (
                  <input
                    {...props}
                    name={name}
                    autoComplete="off"
                    readOnly={saving}
                    value={form[name]}
                    onChange={(event) => set(name, event.target.value)}
                  />
                )}
              </Field>
            ))}
            <Field label="Genre">
              {(props) => (
                <select
                  {...props}
                  name="subgenre_id"
                  value={form.subgenre_id}
                  onChange={(event) => set("subgenre_id", event.target.value)}
                >
                  {!inList && <option value={book.subgenre_id}>{`${book.genre}: ${book.subgenre}`}</option>}
                  {genres?.flatMap((genre) =>
                    genre.subgenres.map(({ id, name }) => (
                      <option key={id} value={id}>{`${genre.name}: ${name}`}</option>
                    )),
                  )}
                </select>
              )}
            </Field>
            <Field label="Copies" error={shown.copies}>
              {(props) => (
                <input
                  {...props}
                  name="copies"
                  inputMode="numeric"
                  autoComplete="off"
                  readOnly={saving}
                  value={form.copies}
                  onChange={(event) => set("copies", event.target.value)}
                />
              )}
            </Field>
          </form>
          {/* Outside of the form: it can hold the sign-in form. */}
          {failed?.code === "duplicate" && (
            <Notice tone="error">{`This book is already in the Catalog${twinCopies(failed)}. Nothing was changed.`}</Notice>
          )}
          {failed && failed.code !== "duplicate" && <ErrorNotice error={failed} onAction={save} />}
          <div className="flex flex-wrap justify-between gap-3">
            <Button variant="secondary" className="text-danger!" disabled={saving || removing} onClick={() => setAsking(true)}>
              Delete
            </Button>
            <Button type="submit" form={formId} busy={saving || removing}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      </Dialog>
      {asking && (
        <DeleteDialog
          book={book}
          removing={removing}
          error={notRemoved}
          onClose={closeQuestion}
          onRetry={remove}
          onDelete={() => {
            setNotRemoved(null);
            remove().catch(() => {}); // It is in `notRemoved`.
          }}
        />
      )}
    </>
  );
}

function twinCopies(error: ApiError) {
  const twin = error.items?.[0] as { book?: Book } | undefined;
  return twin?.book ? `, with ${copiesOf(twin.book.copies)}` : "";
}

function photosOf({ photos }: Book) {
  return photos.length ? ` and ${photos.length === 1 ? "1 photo" : `${photos.length} photos`}` : "";
}

type DeleteProps = {
  book: Book;
  removing: boolean;
  error: ApiError | null;
  onClose: () => void;
  onRetry: () => Promise<void>;
  onDelete: () => void;
};

function DeleteDialog({ book, removing, error, onClose, onRetry, onDelete }: DeleteProps) {
  return (
    <Dialog open onClose={onClose} title="Delete this book?">
      <div className="grid gap-4">
        <div>
          <p className="line-clamp-4 font-medium wrap-anywhere">{book.title}</p>
          <p className="mt-1">{`${copiesOf(book.copies)}${photosOf(book)} will be removed from the Catalog. This cannot be undone.`}</p>
        </div>
        {error && <ErrorNotice error={error} onAction={onRetry} />}
        <div className="flex flex-wrap justify-end gap-3">
          {/* Too late once it is sent. */}
          <Button variant="secondary" disabled={removing} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={removing} onClick={onDelete}>
            Delete
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
