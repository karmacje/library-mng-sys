"use client";

import { useEffect, useId, useRef, useState } from "react";

import { singleTap } from "@/components/genres/single-tap";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { ErrorNotice } from "@/components/ui/notice";
import { type ApiError, toApiError } from "@/lib/errors";
import { useMessages } from "@/lib/messages";
import { useTaxonomy, useTaxonomyEditor } from "@/lib/taxonomy";
import type { Genre, Subgenre } from "@/lib/types";

type Props = {
  genre: Genre;
  /** Left out: the whole genre is deleted. */
  subgenre?: Subgenre;
  onClose: () => void;
  onDeleted: () => void;
  /** It was deleted, or became the last one, somewhere else. The list has been loaded again. */
  onChanged: () => void;
};

/** Asks first. If books use it, the same dialog asks where to move them. */
export function DeleteDialog({ genre, subgenre, onClose, onDeleted, onChanged }: Props) {
  const { genres, reload } = useTaxonomy();
  const { changing, change } = useTaxonomyEditor();
  const { showError } = useMessages();
  const [used, setUsed] = useState(false);
  const [target, setTarget] = useState("");
  const [problem, setProblem] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [deleting, setDeleting] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const warning = useId();

  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  useEffect(() => {
    if (used) select.current!.focus();
  }, [used]);

  const { id, name } = subgenre ?? genre;
  const kind = subgenre ? "sub-genre" : "genre";
  const targets = (genres ?? [])
    .filter((other) => subgenre || other.id !== genre.id)
    .map((other) => ({ ...other, subgenres: other.subgenres.filter((place) => place.id !== id) }))
    .filter((other) => other.subgenres.length > 0);

  function refuse(text: string) {
    setProblem(text);
    select.current?.focus();
  }

  /** Throws what has no place beside the field. */
  async function remove() {
    if (used && !target) return refuse("Choose a sub-genre.");
    setProblem("");
    setDeleting(true);
    try {
      const action = subgenre ? "delete_subgenre" : "delete_genre";
      const list = await change({ action, id, ...(target && { move_books_to: target }) });
      if (list) onDeleted();
      else if (error) throw error;
    } catch (reason) {
      const failure = toApiError(reason);
      if (failure.code === "genre_in_use") return setUsed(true);
      // The dialog was closed meanwhile.
      if (!open.current) return showError(failure, failure.code === "not_found" ? reload : undefined);
      if (failure.code !== "not_found" && failure.code !== "invalid_input") throw failure;

      const list = await reload();
      const places = subgenre ? (list.find((other) => other.id === genre.id)?.subgenres ?? []) : list;
      if (places.length < 2 || !places.some((place) => place.id === id)) return onChanged();
      // So it was the target that is gone.
      setTarget("");
      refuse("That sub-genre no longer exists. Choose another one.");
    } finally {
      setDeleting(false);
    }
  }

  async function submit() {
    setError(null);
    await remove().catch(setError);
  }

  return (
    <Dialog open onClose={onClose} title={`Delete “${name}”?`}>
      <div className="grid gap-4">
        <p className="wrap-anywhere">
          {subgenre
            ? `This sub-genre of “${genre.name}” is deleted.`
            : `${genre.subgenres.length === 1 ? "Its sub-genre is" : "Its sub-genres are"} deleted too: ${genre.subgenres.map((place) => place.name).join(", ")}.`}
        </p>
        {used && (
          <>
            <p id={warning} className="font-medium">
              Books use this {kind}. Choose where to move them before it is deleted.
            </p>
            <Field label="Move the books to" error={problem}>
              {(props) => (
                <select
                  {...props}
                  ref={select}
                  aria-describedby={[warning, props["aria-describedby"]].filter(Boolean).join(" ")}
                  value={target}
                  onChange={(event) => {
                    setTarget(event.target.value);
                    setProblem("");
                  }}
                  className={`${props.className} text-ellipsis`}
                >
                  <option value="">Choose a sub-genre</option>
                  {targets.map((other) => (
                    <optgroup key={other.id} label={other.name}>
                      {other.subgenres.map((place) => (
                        <option key={place.id} value={place.id}>
                          {place.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              )}
            </Field>
          </>
        )}
        {error && <ErrorNotice error={error} onAction={remove} onClose={() => setError(null)} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={(event) => singleTap(event, onClose)}>
            Cancel
          </Button>
          <Button variant="danger" busy={changing} onClick={(event) => singleTap(event, submit)}>
            {deleting ? "Deleting…" : used ? "Move books and delete" : "Delete"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
