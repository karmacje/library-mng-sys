"use client";

import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { DeleteDialog } from "@/components/genres/delete-dialog";
import { focusIfLost } from "@/components/genres/focus";
import { NameForm } from "@/components/genres/name-form";
import { singleTap } from "@/components/genres/single-tap";
import { Button } from "@/components/ui/button";
import { type ApiError, toApiError } from "@/lib/errors";
import { useMessages } from "@/lib/messages";
import { useTaxonomy, useTaxonomyEditor } from "@/lib/taxonomy";
import type { Genre, Subgenre, TaxonomyChange } from "@/lib/types";

type Doomed = { genre: Genre; subgenre?: Subgenre };

const changed = (name: string) =>
  `“${name}” has already been changed or deleted, maybe in another tab. The list has been loaded again.`;

/** IDs of the page, to put the focus where the user was. */
const headingOf = (genre: Genre) => `genre-${genre.id}`;
const ADD_GENRE = "add-genre";

/** The genre list, for the owner. Every change is sent at once, one at a time. */
export function GenreEditor() {
  const { genres, reload } = useTaxonomy();
  const { failed, change } = useTaxonomyEditor();
  const { message, close, showError, showInfo } = useMessages();
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  /** For screen readers: everybody else sees the list change. */
  const [news, setNews] = useState("");
  const editor = useRef<HTMLDivElement>(null);

  // A newer list makes "Try again" of an older move pointless.
  const failedMove = useRef<ApiError | null>(null);
  const forgetMove = useEffectEvent(() => {
    if (message && "error" in message && message.error === failedMove.current) close(message.id);
  });
  useEffect(() => forgetMove(), [genres]);

  async function loadAgain(name: string) {
    await reload();
    showInfo(changed(name));
  }

  /** False: another change was still running. Something that no longer exists is said here, and not thrown. */
  async function send(wanted: TaxonomyChange, name: string, done: string): Promise<boolean> {
    try {
      if (!(await change(wanted))) return false;
      setNews(done);
    } catch (error) {
      if (toApiError(error).code !== "not_found") throw error;
      await loadAgain(name).catch((reason) => showError(reason, () => loadAgain(name)));
    }
    return true;
  }

  async function move(action: "move_genre" | "move_subgenre", { id, name }: Subgenre, to: number, button: string) {
    async function attempt() {
      const done = `“${name}” is now number ${to + 1}.`;
      if (!(await send({ action, id, position: to }, name, done))) return false;
      const moved = document.getElementById(button);
      // Safari gives no focus to a tapped button. After "Try again" the focus was in the message.
      if (!editor.current?.contains(document.activeElement)) moved?.focus();
      if (document.activeElement === moved) moved?.scrollIntoView({ block: "nearest" });
      return true;
    }
    try {
      await attempt();
    } catch (reason) {
      const error = (failedMove.current = toApiError(reason));
      showError(error, async () => {
        if (!(await attempt())) throw error;
      });
    }
  }

  function endDelete({ genre, subgenre }: Doomed) {
    const at = genres!.findIndex((other) => other.id === genre.id);
    const near = subgenre ? genre : (genres![at + 1] ?? genres![at - 1]);
    // Not another one, which was opened while this one was still running.
    flushSync(() => setDoomed((now) => (now?.genre === genre && now.subgenre === subgenre ? null : now)));
    focusIfLost(headingOf(near), ADD_GENRE);
  }

  if (!genres) {
    return failed ? (
      <div className="grid justify-items-start gap-3">
        <p>The genres could not be loaded.</p>
        <Button variant="secondary" onClick={() => reload().catch((error) => showError(error, reload))}>
          Load the genres
        </Button>
      </div>
    ) : (
      <p role="status">Loading the genres…</p>
    );
  }

  return (
    <div ref={editor} className="grid gap-6">
      <p role="status" className="sr-only">
        {news}
      </p>
      <ol className="grid gap-6">
        {genres.map((genre, at) => (
          <li key={genre.id} className="min-w-0 rounded-2xl border border-line bg-paper p-4 md:p-5">
            <Place
              item={genre}
              at={at}
              count={genres.length}
              kind="genre"
              lastOne="The last genre cannot be deleted."
              onRename={(name) =>
                send({ action: "rename_genre", id: genre.id, name }, genre.name, `“${genre.name}” is now “${name}”.`)
              }
              onMove={(to, button) => move("move_genre", genre, to, button)}
              onDelete={() => setDoomed({ genre })}
            >
              <h2 id={headingOf(genre)} tabIndex={-1} className="text-lg font-semibold wrap-anywhere">
                {genre.name}
              </h2>
            </Place>
            <ol aria-label={`Sub-genres of ${genre.name}`} className="my-3 border-y border-line">
              {genre.subgenres.map((subgenre, place) => (
                <li key={subgenre.id} className="border-line py-2 not-first:border-t">
                  <Place
                    item={subgenre}
                    at={place}
                    count={genre.subgenres.length}
                    kind="sub-genre"
                    lastOne="The last sub-genre of a genre cannot be deleted."
                    onRename={(name) =>
                      send(
                        { action: "rename_subgenre", id: subgenre.id, name },
                        subgenre.name,
                        `“${subgenre.name}” is now “${name}”.`,
                      )
                    }
                    onMove={(to, button) => move("move_subgenre", subgenre, to, button)}
                    onDelete={() => setDoomed({ genre, subgenre })}
                  >
                    <p className="wrap-anywhere">{subgenre.name}</p>
                  </Place>
                </li>
              ))}
            </ol>
            <Add
              id={`add-to-${genre.id}`}
              button="Add sub-genre"
              description={`Add sub-genre to ${genre.name}`}
              labels={["Name of the new sub-genre"]}
              onAdd={([name]) =>
                send({ action: "add_subgenre", genre_id: genre.id, name }, genre.name, `“${name}” was added.`)
              }
            />
          </li>
        ))}
      </ol>
      <Add
        id={ADD_GENRE}
        button="Add genre"
        labels={["Name of the new genre", "Its first sub-genre"]}
        onAdd={([name, subgenre_name]) =>
          send({ action: "add_genre", name, subgenre_name }, name, `“${name}” was added.`)
        }
      />
      {doomed && (
        <DeleteDialog
          key={(doomed.subgenre ?? doomed.genre).id}
          {...doomed}
          onClose={() => setDoomed(null)}
          onDeleted={() => {
            setNews(`“${(doomed.subgenre ?? doomed.genre).name}” was deleted.`);
            endDelete(doomed);
          }}
          onChanged={() => {
            const { name } = doomed.subgenre ?? doomed.genre;
            showInfo(changed(name));
            endDelete(doomed);
          }}
        />
      )}
    </div>
  );
}

type PlaceProps = {
  item: Subgenre;
  /** Its place, from 0, and how many there are. */
  at: number;
  count: number;
  kind: "genre" | "sub-genre";
  /** Why there is no **Delete**, when it is the only one. */
  lastOne: string;
  onRename: (name: string) => Promise<boolean>;
  /** `button`: the page ID of the one that was tapped. */
  onMove: (to: number, button: string) => Promise<void>;
  onDelete: () => void;
  /** The name. */
  children: ReactNode;
};

/** A genre or a sub-genre: its name and its buttons, or the form that renames it. */
function Place({ item, at, count, kind, lastOne, onRename, onMove, onDelete, children }: PlaceProps) {
  const { changing } = useTaxonomyEditor();
  const [renaming, setRenaming] = useState(false);
  /** A new name was sent and no answer came: the name on the screen may be the old one. */
  const unsure = useRef(false);
  const { id, name } = item;
  const ids = { up: `${id}-up`, down: `${id}-down`, rename: `${id}-rename` };

  function endRename() {
    flushSync(() => setRenaming(false));
    focusIfLost(ids.rename);
  }

  if (renaming) {
    return (
      <NameForm
        labels={[`New name of the ${kind}`]}
        start={name}
        action="Save"
        onSave={async ([wanted]) => {
          if (wanted !== name || unsure.current) {
            unsure.current = true;
            if (!(await onRename(wanted))) return false;
            unsure.current = false;
          }
          endRename();
          return true;
        }}
        onCancel={endRename}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <div className="min-w-0 flex-1 basis-64">
        {children}
        {count === 1 && <p className="text-sm text-muted">{lastOne}</p>}
      </div>
      <div className="-mx-3 flex md:mx-0">
        <Button
          id={ids.up}
          variant="plain"
          className="scroll-my-6 px-3!"
          aria-label={`Move ${name} up`}
          disabled={at === 0}
          busy={changing}
          onClick={(event) => singleTap(event, () => onMove(at - 1, ids.up))}
        >
          Up
        </Button>
        <Button
          id={ids.down}
          variant="plain"
          className="scroll-my-6 px-3!"
          aria-label={`Move ${name} down`}
          disabled={at === count - 1}
          busy={changing}
          onClick={(event) => singleTap(event, () => onMove(at + 1, ids.down))}
        >
          Down
        </Button>
        <Button
          id={ids.rename}
          variant="plain"
          className="px-3!"
          aria-label={`Rename ${name}`}
          onClick={(event) => singleTap(event, () => setRenaming(true))}
        >
          Rename
        </Button>
        {count > 1 && (
          <Button
            variant="plain"
            className="px-3! text-danger! hover:bg-danger-bg!"
            aria-label={`Delete ${name}`}
            onClick={(event) => singleTap(event, onDelete)}
          >
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}

type AddProps = {
  id: string;
  button: string;
  /** For screen readers, when the page has more than one such button. */
  description?: string;
  labels: string[];
  onAdd: (names: string[]) => Promise<boolean>;
};

/** A button that turns into a form. */
function Add({ id, button, description, labels, onAdd }: AddProps) {
  const [open, setOpen] = useState(false);

  function end() {
    flushSync(() => setOpen(false));
    focusIfLost(id);
  }

  if (!open) {
    return (
      <Button
        id={id}
        variant="secondary"
        aria-label={description}
        className="justify-self-start"
        onClick={(event) => singleTap(event, () => setOpen(true))}
      >
        {button}
      </Button>
    );
  }
  return (
    <NameForm
      labels={labels}
      action="Add"
      onSave={async (names) => {
        if (!(await onAdd(names))) return false;
        end();
        return true;
      }}
      onCancel={end}
    />
  );
}
