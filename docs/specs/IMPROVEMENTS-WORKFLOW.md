# Improvements workflow: clean titles, cover photos, Excel import

Written after the first scan of real books on the real account. Three features, each built in its own worktree and branch by one implementation agent, then checked by one tester. The coordinator merges them.

| Role | Does |
|---|---|
| Coordinator (the session that starts the agents) | Prepares the worktrees, asks the owner for the Excel file, starts the agents, merges, applies migrations to the real project, does the final check |
| Implementation agent, one per feature | Builds one feature with its unit tests, fixes what the tester finds, commits on its branch |
| Tester, one per feature | Uses the feature as a real user would, writes and runs its Playwright tests. Edits only tests |

Contract: [PARENT-SPEC.md](PARENT-SPEC.md). This file wins where it says something else: it changes two old rules, "cover images are never stored" and "keep punctuation" in matching. The way of working of [FRONTEND-WORKFLOW.md](FRONTEND-WORKFLOW.md) still holds ("Handing over to the tester", the test helpers), except that **agents do not push**: only the coordinator does.

## What the owner asked for

| ID | Wish | Feature |
|---|---|---|
| IM-1 | A title that is easy to read: "The Authentic Career: Following the Path of…", not "THE AUTHENTIC CAREER Following the Path of…" | Titles |
| IM-2 | The scanned photo beside each Book in the Catalog, as proof of the scan | Photos |
| IM-3 | A Book with several copies stays one entry, and its photos can be paged through | Photos |
| IM-4 | Import of an Excel file with more than 9,900 books, with tabs per genre and sub-genre | Import |
| IM-5 | Import checks the file: problems are flagged, fixed in the app, and then the import goes on | Import check |
| IM-6 | An import can be removed again, with every Book it added | Import check |

## Stages

| Stage | Who | Starts when |
|---|---|---|
| 0 Prepare | Coordinator | At once. Commits this file, `dev.py` and `README.md`, makes the worktrees, **asks the owner for the Excel file** |
| 1 Titles and Photos | Two implementation agents at once, each followed by its tester | Stage 0. Does not wait for the Excel file |
| 2 Import | One implementation agent, then its tester | The owner has shared the file |
| 3 Merge | Coordinator: Titles, then Photos, then Import | Each when its tester has nothing open |
| 4 Real data | Coordinator and the owner | All checks pass on `prototype` |

Import is not merged before it is finished. Before its last test run it is rebased on `prototype` with Titles and Photos in it.

## Who owns which files

Edit only your own files. If another file really needs a change, make it as small as possible, in its own commit, and name it in the last message.

| | Titles | Photos | Import |
|---|---|---|---|
| Branch | `feature/titles` | `feature/photos` | `feature/excel-import` |
| Migration | `20270102000100_titles.sql` | `20270102000200_photos.sql` | `20270102000300_import.sql` |
| Backend | `ai/extract_prompt.py`, `book_match` in `routers/classify.py` | `routers/save.py` | `routers/imports.py` (new), its line in `main.py`, `requirements.txt` |
| Frontend | `lib/match.ts`, `components/book-title.tsx` (new), the title line of `components/catalog/book-list.tsx` | `lib/photos.ts` (new), `lib/save.ts`, `lib/types.ts`, `lib/demo-catalog.ts`, `components/review/review.tsx`, `components/capture/covers.tsx`, the rest of `components/catalog/` | `components/import/` (new), `lib/import.ts` (new), one button in `components/catalog/catalog.tsx` |
| Backend tests | `test_titles.py` (new), `test_classify.py`, `test_extract.py` | `test_photos.py` (new), `test_save.py`, `tests/bootstrap.sql`, `test_db_schema.py` | `test_import.py` (new), its line in `test_db_schema.py` |
| Vitest | `match` | `photos` (new) | `import` (new), if there is logic to test |
| Playwright, `e2e/web/` | `titles` (new) | `photos` (new), `helpers.ts` | `import` (new) |
| Ports `E2E_PORT`, `WEB_PORT` | 8131, 3111 | 8132, 3112 | 8133, 3113 |

Applied migrations are never edited: the six old ones are on the real project. A function is changed with `create or replace` in the new migration, copied from its last version.

---

## Titles (IM-1)

**What the AI returns.** No new field: the title stays one text, in one form.

| On the cover | Saved title |
|---|---|
| THE AUTHENTIC CAREER / Following the Path of Self-Discovery… | The Authentic Career: Following the Path of Self-Discovery to Professional Fulfillment |
| DIARY of a Wimpy Kid / THE LONG HAUL | Diary of a Wimpy Kid: The Long Haul |
| TREASURE HUNTERS / DANGER DOWN THE NILE | Treasure Hunters: Danger Down the Nile |
| THIS WOVEN KINGDOM | This Woven Kingdom |

- The main title first, also when the cover prints a smaller line above it. Then `: ` and the subtitle, or the part's own title in a series.
- Title case for English instead of capitals, for the author and publisher too: "Maggie Craddock". Names and words that are written in a special way stay: "McKay", "NASA", "iPhone". Other languages follow their own rules.
- Advertising is not part of the title: "#1 bestseller", "Now a major film", "A novel".
- The old rules stay: never invent, never complete what cannot be read, accents and punctuation kept.
- Raise `EXTRACT_PROMPT_VERSION`. Otherwise cached readings keep the old form.

**What the screen shows.** `BookTitle({ title })` shows the part before the first `: ` as the title, and the rest below it, smaller and muted. Without `: ` it shows the whole title. The accessible name of the button stays the full title. Used in the Catalog list. Edit fields show the one text.

**Matching.** A Book saved as "THE AUTHENTIC CAREER Following…" must still be found when the new scan gives "The Authentic Career: Following…". So `book_match` treats `:` like a space, before it collapses spaces. All three copies change together: SQL, `routers/classify.py`, `lib/match.ts`. The unique index `books_match_idx` is built with this function, so the migration ends with `reindex index public.books_match_idx;`.

Checklist:

- [x] The prompt holds the rules above, and its version is new (`test_titles.py::test_prompt_version`)
- [x] `a: b`, `a b` and `A :  B` match each other; `a-b` does not match `a b` (`test_titles.py::test_colon_is_a_space`, `tests/match.test.ts::colon`)
- [x] SQL, Python and TypeScript agree on the same list of examples (`test_titles.py::test_same_rule`)
- [x] A Book saved in capitals without a colon is found as a duplicate of its new form, and the unique index refuses it too (`test_titles.py::test_old_form_is_found`)
- [x] A title and its subtitle are two lines in the Catalog; a title without one is one line; 1,000 characters do not break the card **(phone)** (`titles.spec.ts::title and subtitle`)
- [ ] **(live)** The owner's nine photos, or others like them, give clean titles

---

## Photos (IM-2, IM-3)

**Where they are.** A private Supabase Storage bucket `covers`: JPEG only, 600 KB at most. The browser uploads and reads directly with the owner's session. The backend never sees them, so its 4 MB limit does not matter.

- Path: `<user id>/<receipt>.jpg`. Every scanned row already has its own `receipt`, also when it only adds a copy. So one Book gets one photo per scanned copy, without a new table.
- Policies on `storage.objects` for `authenticated`: select, insert, update and delete, each only when `bucket_id = 'covers'`, the first folder is `(select auth.uid())::text` and `(select public.my_library()) is not null`. Update also has `with check`.
- `receipts` gets `photo boolean not null default false` and `created_at timestamptz not null default now()`. The owner may read `receipts` (policy and grant), but still not write it.
- `save_books` takes `photo` per item and stores it in the receipt.
- `book_json` gets `photos`: the paths of this Book's photos, oldest first, `[]` without any.

**API.** `SaveItem` has an optional `photo` (boolean, default false). A Book has `photos: string[]`. Nothing else changes. CSV stays the same.

**Saving.** `lib/photos.ts`:

| Function | Does |
|---|---|
| `uploadPhotos(rows, getPhoto)` | Uploads the photos of the rows that will be saved, at most four at once, overwriting. Tries each twice. Returns the receipts that worked |
| `signPhotos(paths)` | Links that work for an hour, for all paths in one request |
| `removePhotos(paths)` | After a Book is deleted. A failure is ignored |

Upload comes first, then the save. **A photo that cannot be uploaded never stops the save**: the row is saved without it, and the message says so ("9 books added. 2 photos could not be kept."). The photos in the browser are deleted only after the save, as now. A save that is tried again sends only the photos that have not arrived yet. After a reload it sends all of them to the same paths again, which changes nothing.

**In the Catalog.**

- List: a small photo (3:4) at the left of each Book, on cards and in the wide list. Without a photo: a quiet placeholder of the same size. Load them lazily.
- Several photos: a badge with the number on the small photo.
- Opening a Book shows the photo large above the fields. With several: **Previous** and **Next**, "Photo 2 of 3", arrow keys while it has the focus. Tapping the large photo opens it at full size.
- One `signPhotos` call per page of the Catalog, not one per Book. A link that has expired is signed again, and a photo that still does not load is tried once more at most.
- Deleting a Book deletes its photos, and the question says so.
- Demo: no photos, always `[]`.

Also fix in `components/capture/covers.tsx`: at 1024 px the photo (135 px) is wider than its card (125 px), because the two buttons below stretch the grid column.

Tests have no Storage. `tests/bootstrap.sql` gets the smallest `storage` schema that the migration needs (`buckets`, `objects`, `foldername`). `helpers.ts` gets `mockStorage(page)`, which answers `**/storage/v1/**` and can be told to fail.

Checklist:

- [x] The owner can write and read only below the own folder of `covers`; a stranger and a visitor can do nothing (`test_photos.py::test_storage_policies`)
- [x] A save with `photo` gives the Book its path; a second copy adds a second one, oldest first; a repeated save adds none (`test_photos.py::test_photos_of_book`)
- [x] The owner can read `receipts` and not write it (`test_db_schema.py::test_no_direct_writes`)
- [x] A save without `photo` still works (`test_save.py`, unchanged tests)
- [x] Scan, save, open the Catalog: the photo is there **(phone)** (`photos.spec.ts::photo in the catalog`)
- [x] Three copies: one entry, badge 3, paging by button and by key, ends are disabled **(phone)** (`photos.spec.ts::several copies`)
- [x] A failed upload saves the Book and says so (`photos.spec.ts::failed upload`)
- [x] A Book without a photo, and one whose photo is gone from Storage, show the placeholder (`photos.spec.ts::no photo`)
- [x] Deleting a Book asks Storage to delete its photos (`photos.spec.ts::delete`)
- [x] The demo sends nothing to Storage (`photos.spec.ts::demo`)
- [x] A cover card is never narrower than its photo, at 390, 1024 and 1280 px **(phone)** (`photos.spec.ts::cover cards`)
- [ ] **(live)** A real photo is uploaded, shown and deleted again

Known limits: the nine Books saved before this have no photo, because their photos were deleted from the browser after the save. The free plan holds 1 GB, which is at least 1,700 photos at the largest size and several times that at the usual one. A scan that is discarded after a failed save can leave unused photos behind.

---

## Import (IM-4)

**The file comes first.** No code before it has been read. The repository is public and the file is the owner's: it stays outside the repository, and no title, author or tab content from it goes into a commit, a test or this file. Tests make their own small workbooks.

Step 1, the implementation agent reads the file and reports to the coordinator:

- Every tab: name, header row, columns, number of rows, merged cells, empty or total rows.
- Which tab is which genre and sub-genre, and which ones have no match in the app.
- Missing titles, odd copies ("2 pcs", blank, 0), titles in capitals, rows that are the same book, also across tabs.
- What is unclear. The coordinator asks the owner, in one go. **Building starts after the answers.** The decisions, without book data, are added to this section.

Step 2, build. These points are fixed, the rest follows from the file:

| Point | Decision |
|---|---|
| Where | **Import** beside **Export CSV** in the Catalog, also shown while the Catalog is empty. Owner only |
| Flow | Choose the file, see a preview, press **Import**. Nothing is written before that |
| Preview | Per tab: rows found, genre and sub-genre (a list to change it), new Books, already in the Catalog, and rows that cannot be imported, each with its row number and reason |
| Reading | On the backend with `openpyxl` (`read_only`, `data_only`). The file is sent as it is, not as JSON: `middleware.py` refuses a JSON body with more than 1,000 fields. Requests stay under 4 MB. The unpacked size and the number of rows are limited, because a small file can unpack to a huge one |
| Same book twice in the file | One Book, copies added up |
| Book already in the Catalog | Left as it is, and counted in the result. So importing the same file twice changes nothing |
| Writing | One database function, `import_books`, in one transaction: all or nothing. Set-based, not row by row: Supabase ends a statement after 8 seconds, and the backend's client gives up after 10 |
| Rules | The same checks as `save_books`: owner only, library lock, title not blank, copies 1 to 1,000,000, sub-genre exists. Copies that are added up have the same limit. The server repeats every check when importing and does not trust the preview |
| History | One row per import, with the number and the IDs of the new Books, so that an import can be undone by hand |
| AI | None. 9,900 titles would use up the free quota. Cleaning is limited to rules that cannot damage a title, and is agreed with the owner first |
| Photos | None. Imported Books show the placeholder |

Decided after reading the file, with the owner:

| Point | Decision |
|---|---|
| Layout | A tab can hold several lists side by side. A list starts at its column **BOOK TITLE**, and in that row at every other cell with "title" in it, except a subtitle. It may have **AUTHOR**, **PUBLISHER** and **COPIES**. The cell above is its name, or the name of the tab if there is none. Other columns are ignored. So the preview has one line per list, not per tab |
| Lists that are not side by side | If another title header (BOOK TITLE, BOOK TITLES, BOOKTITLE, TITLE OF BOOK, or TITLE with AUTHOR, PUBLISHER or COPIES in its row) comes below the first one, the file is refused with the tab and the row |
| Sub-genre | The one with the name of the list. What follows in brackets is ignored, and `'` counts as `’`. Without a match the owner chooses |
| Same book in several lists | The first place in the file wins: tab by tab, and in a tab from left to right |
| Copies | Blank or a dash is 1. "2", "2 copies" and "2 pcs" are 2. Anything else cannot be imported |
| Cleaning | Spaces at the ends are cut and several become one. A dash alone is blank. Capitals, spelling and the order of names stay |
| Cannot be imported | A row without a title, with a date as text, with text over 1,000 characters, with an Excel error such as #N/A or with odd copies. Nothing is guessed |
| Empty rows and columns | Reading stops at the last row of each tab that has a value, and short rows are not filled up with empty cells. It does not stop at the first empty row: lists have gaps with books below them. Formatted but empty rows were 3 of 4 in the real file, and most of the time |
| Limits | 4 MB, 50 MB unpacked, 100,000 rows with the empty ones, 20,000 books |
| Mistakes in the file itself | Flagged and fixed in the app: "Import check" below |

API, both for the owner only, with the file itself as the body (`application/octet-stream`):

| Request | Reply |
|---|---|
| `POST /api/import/preview` | `{"blocks": [{"tab", "heading", "subgenre_id", "rows", "new", "in_catalog", "repeated", "problems"}], "copies", "problems": [{"tab", "heading", "row", "reason"}]}`. `subgenre_id` is null without a match. `rows` is the sum of the four numbers after it. `copies` belong to the new Books. At most 200 problems are listed |
| `POST /api/import?import_id=…&subgenre_id=…&subgenre_id=…` | `{"books", "copies", "in_catalog"}`. One `subgenre_id` per block, in the order of the preview. `import_id` is a UUID from the browser and the ID of the history row: the same one again changes nothing and gives the first reply |

A refused file is `invalid_input` with the reason in words. A file with a document type is refused too: its entities can turn 10 KB into gigabytes of text, which the check of the unpacked size does not see.

`list_books` is changed for the export, which now collects its columns in one join: one `book_json` per row was too slow for 10,000 Books.

Checklist:

- [x] A workbook with several tabs gives the right genre, sub-genre and numbers in the preview (`test_import.py::test_preview`)
- [x] The preview writes nothing (`test_import.py::test_preview_writes_nothing`)
- [x] Import, then the same file again: the second time 0 new Books, copies unchanged (`test_import.py::test_twice`)
- [x] The same book in two rows or two tabs is one Book with the copies added up (`test_import.py::test_same_book`)
- [x] One bad row in the database step means nothing is saved (`test_import.py::test_all_or_nothing`)
- [x] 10,000 rows are imported in under 5 seconds on the local database, and the Catalog then lists, searches and exports them, each under 1 second (`test_import.py::test_ten_thousand`)
- [x] Not an Excel file, a damaged or protected one, an empty one, one that is too large or unpacks to too much: a clear error each (`test_import.py::test_bad_files`)
- [x] A stranger gets 403, a visitor 401, and the demo has no button (`test_import.py::test_owner_only`, `import.spec.ts::demo`)
- [x] Choose, preview, change a genre, import, see the Books in the Catalog **(phone)** (`import.spec.ts::import`)
- [x] A double tap, a reload and a lost connection in the middle never import twice (`import.spec.ts::interrupted`)
- [x] The preview of the owner's real file has the same number of rows as the file, counted in another way. Run on the local test database only
- [x] **(live)** The owner imports the real file

## Import check and removal (IM-5, IM-6)

Branch `feature/import-check`, migration `20270102000500_import_remove.sql`. The rule about the owner's file above stays: no title, author or tab content from it in a commit, a test or this file.

**Flow.** **Import** opens the dialog with **Choose Excel file** and the earlier imports. After choosing: the numbers, the flagged rows, the lists with their genres, **Import**. Python finds the problems. Nothing is changed by itself: the owner uses a suggestion, edits, leaves a row out, or says that it is fine. Rows that nobody looked at are imported as they are, or left out if they cannot be imported, and the dialog says how many.

Each group of flagged rows explains itself: what was found, why it matters, what each of its buttons does, and what happens when none is pressed. The buttons say their effect, such as **Do not import** and **Keep as it is**.

After a change the main button is **Check again**, and only then **Import**. So what is imported is what was shown. The server applies the same fixes and every check again when importing.

The fixes are kept in `localStorage`, one slot per owner, with the SHA-256 of the file: closing the dialog or the browser loses nothing, and the same file chosen again has them back. Signing out deletes them with the drafts.

What is flagged, in this order. Rows are compared with `book_match`, inside one list unless it says otherwise:

| Kind | When | Suggestion |
|---|---|---|
| `title` | No title. Cannot be imported | None |
| `text` | A date, an Excel error or more than 1,000 characters. Cannot be imported | For a date as the title: month and day in words, with the year if it is not the current one or the one of the file's other dates; otherwise none |
| `copies` | Not a whole number from 1 to 1,000,000. Cannot be imported | For a volume ("V. 1", "Vol 2"): the volume at the end of the title, 1 copy |
| `pasted` | At least 3 rows in a row that are the same books in the same order as earlier rows of the list. One issue per run | Leave the later ones out |
| `series` | At least 5 titles that differ only in a number at the end, with more than one author. Also every other row of that list by one of those authors, because then only the titles were sorted. One issue per series | None: the most common author can be the wrong one. Author and publisher can be typed once for the whole series |
| `alike` | The same title in the whole file, where author and publisher are each the same, blank on one side or nearly the same (`difflib` 0.85, or one holds the other), but not both the same. One issue per title | Give all of them the fullest details: one Book with the copies added up |
| `repeated` | The same book again in the whole file, not in a `pasted` run. One issue per book | None: the copies are added up |
| `marks` | A stray `*`, `\`, `_`, `<`, `>`, `{`, `}`, `^`, `~` or a sign of broken encoding in a text, or a title without any letter | Without the sign. None for a title without a letter |
| `capitals` | A title or an author with at least 4 letters in capitals only, or a title in small letters only | Capitals at the start of the words |
| `many` | 20 copies or more in one row | None |
| `author` | No author | None |

Rows without a publisher are only counted: most lists have none.

**Removal.** Every Book that the import added is deleted, also when it was edited since. A Book that was scanned since (it has a receipt) stays as it is, with its photos and all its copies: another import leaves it alone, so copies that are taken away here would never come back. Books that were in the Catalog before the import are never touched. A Book that a later import found in the Catalog belongs to the earlier one and goes with it. The dialog says all numbers first, warns when there is a later import, and asks for a second press. The file can be imported again afterwards.

The history row `import_removed` keeps the deleted Books in `before_record`, so that a mistake can be undone by hand. The same removal a second time changes nothing and gives the first reply.

API, owner only:

| Request | Body | Reply |
|---|---|---|
| `POST /api/import/preview` | One line of JSON, `{"fixes": [Fix]}`, then `\n`, then the file | `{"blocks", "copies", "tabs": [{"tab", "reason"}], "issues": [Issue], "changed": [IssueRow], "no_publisher": 0}` |
| `POST /api/import?import_id&subgenre_id…` | The same | As before |
| `GET /api/import` | | `{"items": [{"id", "created_at", "books", "copies", "edited", "scanned", "later"}]}`, newest first. `later` is true when another file was imported after it and not removed, also one that added nothing. The numbers are what is there now. An import that is removed or has nothing left is not listed |
| `DELETE /api/import/{id}` | | `{"books", "copies", "kept"}`: removed Books and their copies, and the number of Books that stay because they were scanned. `not_found` for an unknown one |

- `Fix`: `{"block", "row", "title"?, "author"?, "publisher"?, "copies"?, "skip"?}`. `block` is the place in `blocks` from 0, `row` the row in Excel. A field that is there replaces the cell. `skip` leaves the row out. A fix for a row that is not in the file, or two for the same one, refuse the request.
- `Issue`: `{"kind", "rows": [{"block", "row", "title", "author", "publisher", "copies", "fix"?}], "text"?}`. Texts are as imported; for a row that cannot be imported, as far as they can be read, and `copies` null. `fix` is the suggestion for that row, without `block` and `row`. `text` says more in words for the owner, for example the value that stood under Copies, or "Rows 40 to 66 repeat rows 13 to 39."
- `pasted` also looks at the earlier lists of the file. In it, only the later rows. In `alike` and `repeated`, all rows of the book.
- `changed` has one row for each `Fix`, with the texts of the file and the owner's `fix`. Each can be undone on its own.
- `blocks` have `skipped` too. `rows` is the sum of `new`, `in_catalog`, `repeated`, `problems` and `skipped`. Places in `blocks` do not change through fixes.
- The checks run on the rows after the fixes, so a fixed row is no longer flagged.
- A file and its fixes are 4 MB together at most.

Checklist:

- [x] Each kind is found, and a similar row that is right is not (`test_import_check.py::test_kinds`)
- [x] Every suggestion, sent back as a fix, removes its issue (`test_import_check.py::test_suggestions`)
- [x] The import writes exactly what the last preview said, with edits and left-out rows (`test_import_check.py::test_fixed_import`)
- [x] Wrong fixes are refused with a clear error and write nothing (`test_import_check.py::test_bad_fixes`)
- [x] 10,000 rows are checked in under 10 seconds with the reading (`test_import_check.py::test_speed`)
- [x] Removal deletes exactly the Books of that import, keeps scanned ones and their photos, and leaves all others alone (`test_import_remove.py::test_remove`)
- [x] Removal twice, by a stranger, by a visitor, and of an unknown import (`test_import_remove.py`)
- [x] 10,000 Books are removed in under 5 seconds (`test_import_remove.py::test_speed`)
- [x] Remove, then import the same file again: the same Books as before (`test_import_remove.py::test_import_again`)
- [x] Choose, use a suggestion, edit, leave out, check again, import **(phone)** (`import.spec.ts::check`)
- [x] The fixes are still there after a reload, and gone after signing out (`import.spec.ts::kept fixes`)
- [x] See an earlier import and remove it, with the keyboard too **(phone)** (`import.spec.ts::remove`)
- [x] The owner's original file: the mistakes corrected by hand on 2027-01-02 are flagged. Local test database only
- [ ] **(live)** The owner removes the first import and imports the original file

---

## Setup of a worktree

From the main folder: `git worktree add <folder> -b <branch> prototype`, then in the new folder `pnpm install --frozen-lockfile`. For the backend, Titles and Photos can use the Python of the main folder (`PYTHON=<its full path>` for Playwright). Import makes its own `.venv`, because it adds a package.

The main folder runs the live app with `dev.py` and the real keys. Agents never work in it, never copy its `.env` files, and never call the real Supabase, Gemini or Storage.

## Checks

While building, only your own tests. Before handing over to the coordinator: `pnpm check`, all backend tests, `ruff check .` and `ruff format --check .`, and your own Playwright files. The coordinator runs the full Playwright suite after each merge.

- Run parts that do not depend on each other side by side, but at most two browser suites at once on this PC: each one needs a build, a database and a browser.
- Changing `book_json`, `save_books` or `book_match` can break tests of other features. Fix the test only if this file says the behaviour changes.

## Merging, by the coordinator

For Titles, then Photos, then Import:

1. Read the whole diff once. Check the ownership table, the grants of every new function, and that no key and no data of the owner is in it.
2. Rebase the branch on `prototype`, run all checks, and `git merge --ff-only`.
3. Apply the migration to the real project **before** the merged code runs there: the live app in the main folder reloads by itself. Before Titles, check that no two saved Books become equal under the new rule, or the reindex fails.
4. Compare the functions in the database with the file, and run Supabase's security check.
5. Push `prototype`. Never `main`, never by force, no pull request.

Afterwards: update PRD (sections on photos and the later import), PARENT-SPEC (Book, `SaveItem`, the two changed rules, the import endpoint), and tick the checklists here. Remove the worktrees and branches that are merged.

- Commits carry the repository owner's name only: no co-author lines and no mention of an AI tool, in messages, code or branch names.

## Real data, with the owner

1. **The nine old titles.** The coordinator shows the owner a list, old title and new title, and changes them only after a yes, through `edit_book`, so that the history has them.
2. Scan two books and save them. Scan one of them again and choose **Add copy**. The Catalog shows one entry with two photos.
3. Before the import: export the Catalog as CSV, as a backup.
4. **Ask the owner to import the Excel file.** Compare the result with the preview. Look at 20 Books from different tabs together.

## Last message of each agent

Commit IDs on its branch, open checklist items and why, changes to files it does not own, how long its tests take, and anything the next one must know.
