"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { BookDialog } from "@/components/catalog/book-dialog";
import { BookList } from "@/components/catalog/book-list";
import { Filters } from "@/components/catalog/filters";
import { useBooks } from "@/components/catalog/use-books";
import { useFilter } from "@/components/catalog/use-filter";
import { usePhotos } from "@/components/catalog/use-photos";
import { ImportButton } from "@/components/import/import-button";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { ErrorNotice } from "@/components/ui/notice";
import { type Filter, useCatalogSource } from "@/lib/catalog-source";
import { useMessages } from "@/lib/messages";
import type { Book, BookPage, Genre } from "@/lib/types";

/** Filters, results, edit and export. */
export function Catalog() {
  const source = useCatalogSource();
  const { showError, showInfo } = useMessages();
  const filters = useFilter();
  const { filter, genres, known, change } = filters;
  const { page, error, current, loading, reload } = useBooks(source, known ? filter : null);
  const photos = usePhotos(page?.items);
  const [open, setOpen] = useState<Book | null>(null);
  const summary = useRef<HTMLDivElement>(null);

  const correctPage = useEffectEvent(filters.correctPage);
  const shownPage = current && page?.page;
  useEffect(() => {
    if (shownPage && shownPage !== filter.page) correctPage(shownPage);
  }, [shownPage, filter.page]);

  // A deleted Book had the focus. Without this a keyboard would start again at the top of the page.
  const wasChanged = useRef(false);
  useEffect(() => {
    if (!wasChanged.current) return;
    wasChanged.current = false;
    if (document.activeElement === document.body) summary.current?.focus({ preventScroll: true });
  }, [page]);

  function changed(message: string) {
    showInfo(message);
    wasChanged.current = true;
    reload().catch(() => {}); // It is in `error`.
  }

  // For a second try: the message with its button may still be there after the filter has changed.
  const latest = useRef(filter);
  useEffect(() => void (latest.current = filter));
  async function exportCsv(now: Filter) {
    try {
      saveFile(await source.exportCsv!(now), "catalog.csv");
    } catch (reason) {
      showError(reason, () => exportCsv(latest.current));
    }
  }

  const filtered = !!(filter.q || filter.genre_id || filter.subgenre_id);
  return (
    <div className="grid gap-6">
      <Filters {...filters} />
      <section aria-label="Results" className="grid gap-4">
        <div
          ref={summary}
          tabIndex={-1}
          className="flex min-h-12 scroll-mt-4 flex-wrap items-center justify-between gap-x-4 gap-y-2"
        >
          <div role="status">
            <Count known={known} loading={loading} page={page} error={!!error} filtered={filtered} />
          </div>
          {source.exportCsv && (
            <div className="flex flex-wrap gap-2">
              <ImportButton />
              {known && !!page?.total && (
                <Button variant="secondary" onClick={() => exportCsv(filters.search())}>
                  Export CSV
                </Button>
              )}
            </div>
          )}
        </div>
        {error && <ErrorNotice key={filterKey(filter)} error={error} onAction={reload} />}
        {page && (page.total > 0 || !loading) && (
          <div aria-busy={loading} className={`grid gap-4 ${loading ? "opacity-60 transition-opacity delay-200" : ""}`}>
            {page.total > 0 ? (
              <BookList books={page.items} photos={photos} onOpen={setOpen} />
            ) : filtered ? (
              <NoMatch filter={filter} genres={genres} onClear={() => change({ q: "", genre_id: undefined, subgenre_id: undefined })} />
            ) : (
              <EmptyCatalog />
            )}
            {page.pages > 1 && (
              <Pages
                page={page}
                onGo={(to) => {
                  change({ page: to });
                  summary.current?.scrollIntoView();
                }}
              />
            )}
          </div>
        )}
      </section>
      {open && (
        <BookDialog
          key={open.id}
          book={open}
          source={source}
          photos={photos}
          onClose={() => setOpen(null)}
          onChanged={changed}
        />
      )}
    </div>
  );
}

const filterKey = (filter: Filter) => JSON.stringify(filter);

type CountProps = { known: boolean; loading: boolean; error: boolean; page: BookPage | null; filtered: boolean };

/** Every copy counts as a book: that is how many stand on the shelves. Below it, how many different ones. */
function Count({ known, loading, error, page, filtered }: CountProps) {
  const note = (text: string) => <p className="text-sm text-muted">{text}</p>;
  if (!known) return note("Waiting for the genre list…");
  if (loading) return note("Loading books…");
  if (error || !page) return note("The books could not be loaded.");
  if (page.total === 0) return note(filtered ? "No books found." : "No books yet.");
  const books = page.copies === 1 ? "1 book" : `${page.copies.toLocaleString("en")} books`;
  const titles =
    page.total === 1
      ? "All copies of one title."
      : `${page.total.toLocaleString("en")} different titles. Some have several copies.`;
  return (
    <>
      <p className="text-lg font-semibold">{filtered ? `${books} found` : `You have ${books}`}</p>
      {page.copies > page.total && note(titles)}
    </>
  );
}

/** Says which filters are on. */
function NoMatch({ filter, genres, onClear }: { filter: Filter; genres: Genre[] | null; onClear: () => void }) {
  const genre = genres?.find(({ id }) => id === filter.genre_id);
  const subgenre = genre?.subgenres.find(({ id }) => id === filter.subgenre_id);
  const on = [
    { label: "Search", value: filter.q },
    { label: "Genre", value: genre?.name },
    { label: "Sub-genre", value: subgenre?.name },
  ].filter(({ value }) => value);
  return (
    <div className="grid justify-items-center gap-4 rounded-2xl border border-line bg-paper p-6 text-center">
      <div className="max-w-full">
        <p className="font-medium">No book matches these filters:</p>
        <ul className="mt-2 text-sm">
          {on.map(({ label, value }) => (
            <li key={label} className="wrap-anywhere">
              <span className="text-muted">{label}:</span> {value}
            </li>
          ))}
        </ul>
      </div>
      <Button onClick={onClear}>Clear filters</Button>
    </div>
  );
}

const EmptyCatalog = () => (
  <div className="grid justify-items-center gap-4 rounded-2xl border border-line bg-paper p-6 text-center">
    <p className="font-medium">The Catalog is empty. Scan some covers to fill it.</p>
    <Link href="/scan" className={buttonClass()}>
      Scan books
    </Link>
  </div>
);

function Pages({ page: { page, pages }, onGo }: { page: BookPage; onGo: (page: number) => void }) {
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3">
      <Button variant="secondary" disabled={page <= 1} onClick={() => onGo(page - 1)}>
        Previous
      </Button>
      <p className="text-sm">{`Page ${page.toLocaleString("en")} of ${pages.toLocaleString("en")}`}</p>
      <Button variant="secondary" disabled={page >= pages} onClick={() => onGo(page + 1)}>
        Next
      </Button>
    </nav>
  );
}

function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Later, because some browsers only start to read it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
