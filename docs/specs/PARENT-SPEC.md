# Parent spec: Library LKKS V2

Source: [PRD](../PRD.md). This spec splits the PRD into three layers and fixes the contracts they share.
If the two disagree, the PRD wins, except for the decisions listed in section 7.

| Layer | Child spec | State |
|---|---|---|
| Backend (FastAPI) | [BACKEND-SPEC.md](BACKEND-SPEC.md) | Built and tested. Live checks remain |
| Database (Supabase) | Written when a real Supabase project exists. The migrations the API calls are built with the backend | Partly covered by the backend |
| Frontend (Next.js) | [FRONTEND-SPEC.md](FRONTEND-SPEC.md) | Built and tested. Live checks remain |

## 1. User stories

Each story is done when every criterion is true. `BE`, `DB` and `FE` refer to section 2.

| ID | Story | Done when | Features |
|---|---|---|---|
| US-1 | As the owner, I sign in once on my phone or laptop and stay signed in. | A reload keeps the session. A bad or expired token gets 401 and is never treated as demo. Public sign-up is off. | DB-1, BE-2, FE-2 |
| US-2 | As a user, I capture or upload many covers and remove or retake any before scanning. | The counter shows n/30 (demo n/5). Extra covers are refused with a message. JPG, PNG and WebP work. | FE-3 |
| US-3 | As a user, I see progress while the batch is read and sorted. | Progress moves per group of six. **Stop** finishes the current request and keeps what was read. New captures wait for the next batch. | BE-4, BE-5, FE-4 |
| US-4 | As a user, I check and correct every book in one table before saving. | Doubtful rows are highlighted. Every field is editable. An edit keeps the genre until **Re-sort**. Nothing is in the Catalog before **Save**. | BE-4, BE-5, FE-5 |
| US-5 | As a user, I decide what happens to each duplicate. | Duplicates in the Catalog and in the batch are flagged. **Add copy** or **Skip** is required. The server refuses an undecided one. | DB-3, BE-5, BE-6, FE-5 |
| US-6 | As a user, my photos, text and genres survive a reload until I save or discard the batch. | IndexedDB restores the batch and decisions. Sign-out clears it. Owner and demo drafts stay apart. | FE-3 |
| US-7 | As the owner, I browse by genre and sub-genre, search, edit, change copies, delete with confirmation and export CSV. | Filters and search combine. Delete asks first. The CSV opens safely in Excel. | DB-3, BE-7, FE-6 |
| US-8 | As the owner, I add, rename, reorder and remove genres, moving books first when a genre is in use. | No book is ever left without a genre. Each genre keeps at least one sub-genre. | DB-3, BE-8, FE-7 |
| US-9 | As a user, every error says what happened, what was kept and what to do next. | Every failure uses the shared envelope and a code from section 5. | BE-1, FE-8 |
| US-10 | As a visitor, I try the app with 5 books without signing up. | **Try demo** reads and sorts up to 5 covers. Results stay in the browser. | BE-4, BE-5, BE-9, FE-9 |
| US-11 | As the owner, demo traffic cannot use up my AI quota or touch my Catalog. | The server enforces the caps, also under simultaneous requests. Demo is off if the counter cannot be read. Demo calls read and write no book and no cache row. | DB-4, BE-9 |

## 2. Features by layer

### Database

| ID | Feature |
|---|---|
| DB-1 | `libraries` and `library_members` (one owner, no roles), row-level security on every table |
| DB-2 | `genres` and `subgenres` with the 3 genres and 11 sub-genres of the old app |
| DB-3 | `books`, `receipts`, `history`, and the functions that save, edit, delete and change genres in one transaction |
| DB-4 | `demo_usage` with an atomic claim function |
| DB-5 | `ai_result_cache` (owner only, 30 days) and `ai_requests` (repeated `request_id`, 24 hours) |

### Backend

| ID | Feature | PRD step |
|---|---|---|
| BE-1 | App skeleton, settings, error envelope, request-size limit, logging, `/health` | 1 |
| BE-2 | Owner or demo: token check and membership | 2 |
| BE-3 | Migrations and database access (DB-1 to DB-5) | 2 |
| BE-4 | `/api/extract`, including the shared Gemini call: schema, caps, retry, cut-off replies | 4 |
| BE-5 | `/api/classify`, including duplicates found | 4 |
| BE-6 | `/api/books/save` | 5 |
| BE-7 | Catalog: list, search, edit, delete, CSV | 6 |
| BE-8 | Genre list: read and change | 6 |
| BE-9 | Demo protection | 7 |
| BE-10 | AI result cache and repeated requests | 4 |

### Frontend

| ID | Feature | PRD step |
|---|---|---|
| FE-1 | Next.js skeleton, `/api/*` rewrite to FastAPI | 1 |
| FE-2 | Owner sign-in and sign-out with Supabase Auth | 2 |
| FE-3 | Camera, upload, resizing (896px, JPEG 0.8, 600 KB), limits, IndexedDB drafts | 3 |
| FE-4 | Scan queue: groups of up to six and under 4 MB, then one sort, progress, Stop | 4 |
| FE-5 | Review table: highlights, edit, retake, Re-sort, duplicates, Save | 5 |
| FE-6 | Catalog screen | 6 |
| FE-7 | Genre editor | 6 |
| FE-8 | Error messages | 1 to 7 |
| FE-9 | Demo mode: notice, browser-only Catalog | 7 |

## 3. Build order

1. Backend BE-1 to BE-10, with the migrations it calls. Gemini and Supabase sign-in are stubbed; SQL runs on a real local PostgreSQL.
2. Supabase project, owner account and migrations applied; one real cover read and sorted.
3. Frontend FE-1 to FE-9.
4. Deploy, Playwright and the real-cover accuracy check.

A step starts after the previous one passes its checklist.

## 4. Shared API contract

JSON field names are `snake_case`. Unknown fields are rejected. Text is trimmed and Unicode NFC; title, author and publisher hold at most 1,000 characters. Item IDs match `^[A-Za-z0-9_-]{1,100}$` and are unique in a request. The owner sends `Authorization: Bearer <Supabase access token>`; a request with no such header is demo.

### `POST /api/extract` (owner 1 to 6 items, demo 1 to 5)

Request: as in PRD section 6, plus optional `"skip_cache": true` for a retake.

Reply item: `id`, `status`, `title`, `author`, `publisher`, `confidence`, `field_confidence`, and `error` (a code from section 5) when `status` is `error`.

| `status` | Meaning |
|---|---|
| `ready` | Title present, overall and every filled field at 0.75 or more |
| `needs_attention` | A title is missing or something is below 0.75 |
| `unreadable`, `non_book` | No usable book on the image; text fields are blank |
| `error` | This item failed; the others are not affected |

Undecodable data, or data that is not the stated image type, makes that item `error` with `invalid_input`. A cover over 600 KB or a body over 4 MB refuses the whole request with `too_large`.

### `POST /api/classify` (owner 1 to 30 items, demo 1 to 5)

```json
{ "request_id": "uuid", "skip_cache": false,
  "items": [{ "id": "cover-1", "title": "...", "author": "", "publisher": "" }] }
```

```json
{ "request_id": "uuid",
  "items": [{ "id": "cover-1", "status": "ready", "genre_id": "uuid", "subgenre_id": "uuid", "confidence": 0.9,
              "duplicate": null }],
  "usage": { "input_tokens": 0, "output_tokens": 0 } }
```

- `status` is `ready`, `needs_attention` (below 0.75) or `error`. On `error` both genre IDs are `null` and `error` holds the code.
- `duplicate` is `null`, `{"type": "catalog", "book": {...}}` or `{"type": "batch", "of": "<id of the first such item>"}`. A Catalog match wins over a batch match.
- A Catalog match keeps that Book's genre and a batch match takes the first item's genre. Neither is sent to the AI.
- Demo only gets `batch` matches. The browser checks its own demo Catalog.

### `POST /api/books/save` (owner, 1 to 30 items)

```json
{ "request_id": "uuid",
  "items": [{ "receipt": "uuid", "title": "...", "author": "", "publisher": "",
              "subgenre_id": "uuid", "copies": 1, "photo": false, "duplicate_action": null }] }
```

- `receipt` is made by the browser once per scanned item and kept in the draft.
- `duplicate_action` is `null` or `"add_copy"`. A **Skip** row is not sent.
- Rows are handled in order in one transaction. Any refused row means nothing is saved.
- `copies` is 1 to 1,000,000. A missing `subgenre_id` gives `not_found`.
- `photo`, false when it is missing: the browser has put the photo in the bucket `covers` as `<user id>/<receipt>.jpg`.
- A known `receipt` is reported as `already_saved` and changes nothing, except that `photo: true` is still noted.
- A row matching a Book (or an earlier row) without `add_copy` gives 409 `duplicate` and lists every such row in `error.items` as `{"receipt", "book"}`.
- `add_copy` adds `copies` to the match and keeps its genre. If the match is gone, the row becomes a new Book.

Reply: `{"request_id", "items": [{"receipt", "result": "created" | "copies_added" | "already_saved", "book_id"}]}`. `book_id` is null when an already saved Book was deleted since.

### Catalog and genre list

| Request | Detail |
|---|---|
| `GET /api/books` | Query: `q`, `genre_id`, `subgenre_id`, `sort` (`title`, `copies`), `page`. Reply: `items`, `total`, `copies`, `page`, `pages`; 24 per page. `total` Books were found, with `copies` copies. The screen shows the copies first. `q` is literal text of at most 200 characters, case ignored, over title, author and publisher |
| `GET /api/books/export` | Same filters, all rows. Columns: title, author, publisher, copies, genre, sub_genre |
| `PATCH /api/books/{id}` | Any of `title`, `author`, `publisher`, `copies`, `subgenre_id`. Reply: the Book. An edit that would equal another Book gives 409 `duplicate` |
| `DELETE /api/books/{id}` | 204. The screen asks for confirmation, and then deletes the photos |
| `POST /api/import/preview`, `POST /api/import`, `GET /api/import`, `DELETE /api/import/{id}` | Import an Excel file, see the earlier imports, remove one: [IMPROVEMENTS-WORKFLOW.md](IMPROVEMENTS-WORKFLOW.md), "Import" and "Import check and removal" |
| `GET /api/taxonomy` | `{"genres": [{"id", "name", "subgenres": [{"id", "name"}]}]}` in display order |
| `POST /api/taxonomy` | One change, below. Reply: the new list |

A Book is `id`, `title`, `author`, `publisher`, `copies`, `genre_id`, `genre`, `subgenre_id`, `subgenre`, `photos`. `photos` are paths in the private bucket `covers`, oldest first. The browser asks Supabase Storage for links that work for an hour.

| `action` | Fields |
|---|---|
| `add_genre` | `name`, `subgenre_name` |
| `rename_genre`, `rename_subgenre` | `id`, `name` |
| `move_genre`, `move_subgenre` | `id`, `position` (from 0) |
| `add_subgenre` | `genre_id`, `name` |
| `delete_genre`, `delete_subgenre` | `id`, and `move_books_to` (a sub-genre ID) when books use it |

## 5. Errors

Envelope: PRD section 6. `request_id` is the one sent, or a new one. `error.items` is present only where this spec says so.

| Code | HTTP | `action` |
|---|---|---|
| `invalid_input` | 422 | `fix_input` |
| `too_large` | 413 | `fix_input` |
| `batch_full` | 422 | `scan_this_batch` |
| `unauthenticated` | 401; 403 for a valid account that is not the owner | `sign_in` |
| `not_found` | 404 | `reload` |
| `duplicate` | 409 | `choose_duplicate_action` |
| `genre_in_use` | 409 | `choose_replacement` |
| `demo_limit_reached` | 429 | `come_back_tomorrow` |
| `rate_limited` | 429 | `wait` |
| `quota_exhausted` | 429 | `try_later` |
| `not_configured`, `auth_rejected` | 503 | `check_setup` |
| `ai_unavailable` | 503 | `retry` |
| `timeout` | 504 | `retry` |
| `database_unavailable` | 503 | `retry` |
| `internal_error` | 500 | `retry` |
| `invalid_model_reply`, `refused` | On an item, not the request | |

`retry_after_seconds` is present for the 429 codes.

An unknown route gives `not_found`. A wrong method gives `invalid_input` with status 405. A missing setting, such as the demo salt, gives `not_configured`.

## 6. Rules every layer keeps

- The Gemini key and the Supabase secret key exist only on the backend.
- Owner data is read with the owner's token, under row-level security. The secret key is used only for `demo_usage` and `ai_requests`.
- Tables are written through database functions, except the cache. `books`, `receipts`, `history` and the genre tables accept no direct writes.
- Matching: trim, collapse spaces, a colon counts as a space, ignore case, keep other punctuation and accents. The database decides; the backend copies the rule only to find duplicates inside a batch.
- The API never stores or logs cover images. After a save the owner's browser keeps them in Supabase Storage, where only the owner can reach them. Demo photos never leave the visitor's browser, except to be read by the AI.
- No in-memory counters, locks or queues: functions are stateless.

## 7. Decisions where the PRD is silent

| Decision | Why |
|---|---|
| Added codes `duplicate`, `genre_in_use`, `not_found`, `internal_error` | The PRD blocks these cases but names no code |
| Added table `ai_requests` holding the text reply per caller and `request_id` | "A repeated `request_id` does not call the AI twice" needs shared storage, for demo too |
| Demo caps count `extract` and `classify` separately, each 2 per visitor and 25 in total per UTC day | Gives the PRD's 50 requests, and calling one endpoint directly cannot pass the cap. A demo retake or Re-sort uses one |
| Everyone may read the genre list | The PRD gives `GET /api/taxonomy` to anyone. Books stay private |
| The last genre cannot be deleted | Every Book needs a genre |
| Groups of covers are also limited by size | Six covers at 600 KB are about 4.9 MB once encoded, over the 4 MB limit |
| Editing a Book into another is refused, not merged as in the old app | The PRD adds copies only through **Add copy** or a direct edit |
| One recovery per AI request: either one retry or one split | Keeps the worst case inside hosting time limits |

## 8. Out of scope

PRD section 14.
