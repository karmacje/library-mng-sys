import { BookTitle } from "@/components/book-title";
import { SmallPhoto } from "@/components/catalog/book-photos";
import type { PhotoLinks } from "@/components/catalog/use-photos";
import type { Book } from "@/lib/types";

const COLUMNS =
  "lg:grid lg:grid-cols-[3rem_minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)_minmax(0,2fr)_4.5rem] lg:gap-x-4 lg:px-4";

type Props = { books: Book[]; photos: PhotoLinks; onOpen: (book: Book) => void };

/** Cards, and from 1024 px a list with columns. The whole card or line opens the Book. */
export function BookList({ books, photos, onOpen }: Props) {
  return (
    <div className="lg:overflow-hidden lg:rounded-2xl lg:border lg:border-line lg:bg-paper">
      {/* Each Book repeats these words for screen readers. */}
      <div aria-hidden className={`hidden border-b border-line py-3 text-sm font-medium text-muted ${COLUMNS}`}>
        <span>Photo</span>
        <span>Title</span>
        <span>Author</span>
        <span>Publisher</span>
        <span>Genre</span>
        <span className="text-right">Copies</span>
      </div>
      <ul aria-label="Books" className="grid gap-3 lg:block lg:divide-y lg:divide-line">
        {books.map((book) => (
          <li
            key={book.id}
            className={`relative grid min-w-0 grid-cols-[4rem_minmax(0,1fr)] grid-rows-[auto_1fr] gap-x-4 rounded-2xl border border-line bg-paper p-4 text-sm hover:bg-tint lg:grid-rows-none lg:rounded-none lg:border-x-0 lg:border-b-0 lg:py-3 lg:first:border-t-0 ${COLUMNS}`}
          >
            <SmallPhoto paths={book.photos} photos={photos} />
            <button
              type="button"
              onClick={() => onOpen(book)}
              className="block w-full min-w-0 cursor-pointer self-start text-left text-base font-medium after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-green-dark lg:text-sm lg:after:rounded-none"
            >
              <BookTitle title={book.title} />
            </button>
            <dl className="mt-2 grid gap-1 lg:contents">
              <Detail label="Author">{book.author}</Detail>
              <Detail label="Publisher">{book.publisher}</Detail>
              <Detail label="Genre">{`${book.genre}: ${book.subgenre}`}</Detail>
              <Detail label="Copies" className="lg:text-right">
                {book.copies.toLocaleString("en")}
              </Detail>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A blank one takes no room on a card, and leaves its column empty. */
function Detail({ label, className = "", children }: { label: string; className?: string; children: string }) {
  return (
    <div className={`min-w-0 gap-3 ${children ? "flex lg:block" : "hidden lg:block"} ${className}`}>
      <dt className="w-16 shrink-0 text-muted lg:sr-only">{label}</dt>
      <dd className="line-clamp-3 min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}
