"use client";

import { type ReactNode, useRef } from "react";

import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";
import { MAX_SEARCH, type useFilter } from "@/components/catalog/use-filter";

/** Genre tabs, the sub-genres of the chosen genre, search box and sort. */
export function Filters({ filter, genres, change, text, setText, search, endTyping }: ReturnType<typeof useFilter>) {
  const box = useRef<HTMLInputElement>(null);
  const genre = genres?.find(({ id }) => id === filter.genre_id);
  return (
    <div className="grid gap-4">
      {/* Keeps its height while the list is on its way. */}
      <div role="group" aria-label="Genres" className="flex min-h-11 flex-wrap gap-x-1 border-b border-line">
        {genres && (
          <>
            <Tab on={!genre} onClick={() => change({ genre_id: undefined, subgenre_id: undefined })}>
              All genres
            </Tab>
            {genres.map(({ id, name }) => (
              <Tab key={id} on={genre?.id === id} onClick={() => change({ genre_id: id, subgenre_id: undefined })}>
                {name}
              </Tab>
            ))}
          </>
        )}
      </div>
      {genre && (
        <div role="group" aria-label="Sub-genres" className="flex flex-wrap gap-2">
          <Chip on={!filter.subgenre_id} onClick={() => change({ subgenre_id: undefined })}>
            All sub-genres
          </Chip>
          {genre.subgenres.map(({ id, name }) => (
            <Chip key={id} on={filter.subgenre_id === id} onClick={() => change({ subgenre_id: id })}>
              {name}
            </Chip>
          ))}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            search();
            endTyping();
          }}
        >
          <Field label="Search">
            {(props) => (
              <div className="relative">
                <input
                  {...props}
                  ref={box}
                  // The browser's own button to clear it has a colour of its own.
                  className={`${props.className} pr-12 [&::-webkit-search-cancel-button]:hidden`}
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  maxLength={MAX_SEARCH}
                  placeholder="Title, author or publisher"
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onBlur={endTyping}
                />
                {text && (
                  <button
                    type="button"
                    aria-label="Clear text"
                    onClick={() => {
                      setText("");
                      box.current!.focus();
                    }}
                    className="absolute inset-y-0 right-0 flex min-w-11 cursor-pointer items-center justify-center rounded-xl text-green hover:bg-tint"
                  >
                    <Icon name="close" className="size-4" />
                  </button>
                )}
              </div>
            )}
          </Field>
        </form>
        <Field label="Sort by">
          {(props) => (
            <select
              {...props}
              value={filter.sort}
              onChange={(event) => change({ sort: event.target.value === "copies" ? "copies" : "title" })}
            >
              <option value="title">Title</option>
              <option value="copies">Most copies</option>
            </select>
          )}
        </Field>
      </div>
    </div>
  );
}

type ChoiceProps = { on: boolean; onClick: () => void; children: ReactNode };

const Tab = ({ on, onClick, children }: ChoiceProps) => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onClick}
    className={
      "-mb-px min-h-11 min-w-11 cursor-pointer rounded-t-xl border-b-3 px-3 py-2 text-left text-sm font-medium wrap-anywhere " +
      (on ? "border-green bg-tint text-green-dark" : "border-transparent text-muted hover:bg-tint")
    }
  >
    {children}
  </button>
);

const Chip = ({ on, onClick, children }: ChoiceProps) => (
  <button
    type="button"
    aria-pressed={on}
    onClick={onClick}
    className={
      "flex min-h-11 min-w-11 cursor-pointer items-center gap-2 rounded-xl border px-4 py-2 text-left text-sm " +
      (on ? "border-green bg-tint font-medium text-green-dark" : "border-line bg-paper hover:bg-tint")
    }
  >
    {on && <Icon name="check" className="size-4" />}
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </button>
);
