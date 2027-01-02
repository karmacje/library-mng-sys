/** The API contract: docs/specs/PARENT-SPEC.md, section 4. */

export type Subgenre = { id: string; name: string };
export type Genre = { id: string; name: string; subgenres: Subgenre[] };
export type Taxonomy = { genres: Genre[] };

export type BookText = { title: string; author: string; publisher: string };
export type Book = BookText & {
  id: string;
  copies: number;
  genre_id: string;
  genre: string;
  subgenre_id: string;
  subgenre: string;
  /** Paths in Storage, oldest first. */
  photos: string[];
};

export type Usage = { input_tokens: number; output_tokens: number };
export type Reply<Item> = { request_id: string; items: Item[]; usage: Usage };

/** `POST /api/extract` */
export type CoverInput = { id: string; mime_type: string; data: string };
export type ExtractItem = BookText & {
  id: string;
  status: "ready" | "needs_attention" | "unreadable" | "non_book" | "error";
  confidence: number;
  field_confidence: { title: number; author: number; publisher: number };
  error?: string;
};

/** `POST /api/classify` */
export type ClassifyInput = BookText & { id: string };
export type Duplicate = { type: "catalog"; book: Book } | { type: "batch"; of: string };
export type ClassifyItem = {
  id: string;
  status: "ready" | "needs_attention" | "error";
  genre_id: string | null;
  subgenre_id: string | null;
  confidence: number;
  duplicate: Duplicate | null;
  error?: string;
};

/** `POST /api/books/save` */
export type SaveItem = BookText & {
  receipt: string;
  subgenre_id: string;
  copies: number;
  duplicate_action: "add_copy" | null;
  /** The photo is in Storage. */
  photo?: boolean;
};
export type SaveResult = {
  receipt: string;
  result: "created" | "copies_added" | "already_saved";
  book_id: string | null;
};
/** `error.items` of a 409 `duplicate` from a save. */
export type SaveDuplicate = { receipt: string; book: Book };

/** `GET /api/books` and `PATCH /api/books/{id}` */
/** `total` Books were found, on all pages together, with `copies` copies. */
export type BookPage = { items: Book[]; total: number; copies: number; page: number; pages: number };
export type BookChanges = Partial<BookText & { copies: number; subgenre_id: string }>;

/** `POST /api/taxonomy` */
export type TaxonomyChange =
  | { action: "add_genre"; name: string; subgenre_name: string }
  | { action: "add_subgenre"; genre_id: string; name: string }
  | { action: "rename_genre" | "rename_subgenre"; id: string; name: string }
  | { action: "move_genre" | "move_subgenre"; id: string; position: number }
  | { action: "delete_genre" | "delete_subgenre"; id: string; move_books_to?: string };
