# Frontend spec: Library LKKS V2

Parent: [PARENT-SPEC.md](PARENT-SPEC.md). Product: [PRD](../PRD.md). Backend: [BACKEND-SPEC.md](BACKEND-SPEC.md).
Contracts (paths, JSON, statuses, error codes, decisions) live in the parent spec and are not repeated. This file says how to build the screens.
Parallel build: [FRONTEND-WORKFLOW.md](FRONTEND-WORKFLOW.md) splits the work between agents, and wins on build order, file names and interfaces.

## Build order

| Order | Feature | Depends on | Can run at the same time as |
|---|---|---|---|
| 1 | FE-1 Skeleton | Backend | none |
| 2 | FE-8 Errors and the API client | FE-1 | none |
| 3 | FE-3 Capture and drafts | FE-8 | FE-2, FE-6, FE-7 |
| 3 | FE-2 Sign-in | FE-8 | FE-3, FE-6, FE-7 |
| 3 | FE-6 Catalog screen | FE-8 | FE-2, FE-3, FE-7 |
| 3 | FE-7 Genre editor | FE-8 | FE-2, FE-3, FE-6 |
| 4 | FE-4 Scan | FE-3 | FE-5 |
| 4 | FE-5 Review and save | FE-3 | FE-4 |
| 5 | FE-9 Demo mode | FE-4, FE-5, FE-6 | none |

Only the items marked **(live)** need the real Supabase, Gemini or Vercel. Everything else can be built and tested before those are set up.

FE-1 and FE-8 also create every shared file in the next table, with its types and signatures, so that later features do not wait for each other.

## Module layout

Paths are from the repository root.

| File | Holds | Built by |
|---|---|---|
| `app/layout.tsx`, `app/globals.css` | Fonts, colours, page frame | FE-1 |
| `app/page.tsx` | Welcome: sign in, Try demo | FE-2 |
| `app/(app)/layout.tsx` | Menu, mode check, messages | FE-1 |
| `app/(app)/scan/page.tsx` | Capture, progress, review | FE-3 |
| `app/(app)/catalog/page.tsx` | Catalog | FE-6 |
| `app/(app)/genres/page.tsx` | Genre editor | FE-7 |
| `components/ui/` | `Button`, `Dialog` (native `<dialog>`), `Notice`, `Field` | FE-1 |
| `components/capture/`, `components/scan/`, `components/review/`, `components/catalog/`, `components/genres/` | One folder per feature | Its feature |
| `lib/types.ts` | Types of the API contract | FE-1 |
| `lib/api.ts` | The only place that calls `/api` | FE-8 |
| `lib/errors.ts` | `ApiError`, code to text and button | FE-8 |
| `lib/session.tsx` | Supabase client, `useMode()`: `owner`, `demo`, `none` or `loading` | FE-2 |
| `lib/match.ts` | Copy of `book_match` | FE-5 |
| `lib/images.ts` | Checking and resizing a photo | FE-3 |
| `lib/batch.ts`, `lib/batch-scan.ts`, `lib/batch-review.ts` | Batch types, reducers, selectors. Pure: no browser calls | FE-3, FE-4, FE-5 |
| `lib/drafts.ts` | IndexedDB | FE-3 |
| `lib/use-batch.tsx` | Reducer plus saving to IndexedDB, as a context | FE-3 |
| `lib/scan.ts` | Runs the requests of a scan | FE-4 |
| `lib/save.ts` | Saves the rows | FE-5 |
| `lib/taxonomy.tsx` | The one genre list of the app, `useTaxonomy()` | FE-7 |
| `lib/catalog-source.ts`, `lib/demo-catalog.ts` | One interface, two versions: API and demo | FE-6, FE-9 |
| `tests/` | Vitest, for `lib/` | Each feature |
| `e2e/web/` | Playwright, in a real browser | Each feature |

Screens are client components. There is no server-side data reading: every page needs the browser's session, camera or drafts.

## Versions and setup

| Package | Version |
|---|---|
| Node | 24 (`.nvmrc`, `engines`). `supabase-js` needs 22 or newer. This PC has 20.19.5 and must be upgraded |
| `next`, `eslint-config-next` | 16.5.3 |
| `react`, `react-dom` | 19.3.1 |
| `@supabase/supabase-js` | 2.121.0 |
| `idb` | 8.0.4 |
| `tailwindcss`, `@tailwindcss/postcss` | 4.3.5 |
| `typescript` | 6.0.3. `eslint-config-next` does not accept 7 yet |
| `eslint` | 9.39.5. Plugins inside `eslint-config-next` do not accept 10 yet |
| `vitest`, `fake-indexeddb` | 5.1.2, 6.2.9 |
| `@playwright/test`, `@axe-core/playwright` | 1.66.1, 4.14.1 |

Not used, on purpose: `@supabase/ssr` (no page reads data on the server), a component library, a state library, a form library.

| Variable | Where | Meaning |
|---|---|---|
| `API_URL` | Build time, server only | The FastAPI address the rewrite points to. Local default `http://127.0.0.1:8000` |
| `NEXT_PUBLIC_SUPABASE_URL` | Browser | Supabase project |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser | Publishable key. Safe to show |

No other variable starts with `NEXT_PUBLIC_`. The Gemini key and the Supabase secret key never appear in this project's settings.

## Look

Taken from the old app: green on near-white, Geist font, rounded cards, LKKS mark.

| Name | Value | Use |
|---|---|---|
| `background` | `#f6f8f6` | Page |
| `paper` | `#ffffff` | Cards |
| `foreground` | `#24382f` | Text |
| `muted` | `#5f6b63` | Secondary text. The old `#748078` is too faint (3.9 to 1; 4.5 is needed) |
| `line` | `#e3e9e4` | Borders |
| `green`, `green-dark`, `tint` | `#245d43`, `#16442f`, `#edf4ee` | Main button, hover, selected |
| `warn`, `warn-bg` | `#8a5300`, `#fff6e5` | To check |
| `danger`, `danger-bg` | `#a32626`, `#fdeeee` | Errors, delete |

- From 768 px: side menu on the left. Below: menu at the bottom, with **Scan** in the middle.
- Menu: Scan, Catalog, Genres (owner only), and the account or demo button.
- Works from 360 px wide with no sideways scrolling.
- Light theme only.

## Rules for every screen

- Every control has a visible label or an `aria-label`. Touch targets are at least 44 px. Focus is visible.
- Colour is never the only sign: a highlighted row also has an icon and words.
- Progress and results are announced with `role="status"`, errors with `role="alert"`.
- A dialog takes focus, closes with Escape and gives focus back.
- A button that sends something is disabled while it runs. Nothing is sent twice by a double tap.
- Text from covers, books and genres is shown as text only. `dangerouslySetInnerHTML` is not used.
- No book text, photo or token goes to the console, a URL of another site, or an analytics service. Search text in this site's own URL is allowed.

## How to run the checks

PowerShell, from the repository root:

```powershell
pnpm install
```

```powershell
pnpm check
```

```powershell
pnpm e2e
```

`pnpm check` runs `next typegen`, which makes the types a fresh copy lacks, then `tsc --noEmit`, `eslint` and `vitest run`. `pnpm e2e` builds the site and runs every Playwright test. Local use: `pnpm dev`, with the backend on port 8000.

| Rule | How |
|---|---|
| Real backend, fake outside world | Playwright starts `backend/tests/e2e_server.py` (real SQL, fake Gemini, fake sign-in) and the built site with `API_URL` pointing to it |
| Sign-in | `page.route` answers `**/auth/v1/**` with a session whose token is `owner-token` |
| Errors | `page.route` answers `/api/...` with the error envelope. Good paths always use the real backend |
| Camera | Chromium with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` |
| No live calls, ever | Any request to a host other than `127.0.0.1` fails the test |
| Sizes | Each `web` test runs at 1280 px. Those marked **(phone)** also run at 390 px |
| Names | `file::name` in a checklist means: the test's title starts with `name` |

---

## FE-1 Skeleton

Stories: US-2, US-9. Depends on: the backend.

### Behaviour

- Next.js App Router, TypeScript strict, Tailwind, pnpm, at the repository root.
- `next.config.ts`:
  - Rewrite `/api/:path*` to `${API_URL}/api/:path*`. The build fails with a clear message if `API_URL` is missing while `VERCEL` is set.
  - `experimental.proxyTimeout: 120_000`. Next's own proxy gives up after 30 seconds by default, and reading covers may take 90.
  - Headers on every page: `Permissions-Policy: camera=(self), microphone=(), geolocation=()`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Content-Security-Policy: frame-ancestors 'none'`.
- Move Playwright into the root `package.json`. Delete `e2e/package.json` and its lock file. `e2e/playwright.config.ts` gets two projects: `api` (the existing files) and `web` (`e2e/web/`).
- `app/(app)/layout.tsx` shows the menu, and sends a visitor whose mode is `none` to `/`. While the mode is `loading` it shows an empty frame, never the wrong mode.
- ESLint ignores `backend/`. `.env.example` at the root lists the three variables.

### Checklist

- [x] `/api/taxonomy` answers through the rewrite (`e2e/web/skeleton.spec.ts::rewrite reaches the backend`)
- [x] A body just under 4 MB passes the rewrite, and a reply that takes 35 seconds is not cut off. `e2e_server.py` gets a slow test route under `/api/` for this (`e2e/web/skeleton.spec.ts::rewrite carries large and slow requests`)
- [x] The four headers are on every page (`e2e/web/skeleton.spec.ts::security headers`)
- [x] `/scan`, `/catalog` and `/genres` with no mode go to `/` (`e2e/web/skeleton.spec.ts::no mode goes to the welcome page`)
- [x] No sideways scrolling at 360 px, and the menu works **(phone)** (`e2e/web/skeleton.spec.ts::menu and width`)
- [x] A build made with marker values in `GEMINI_API_KEY`, `SUPABASE_SECRET_KEY` and `DEMO_IP_SALT` has neither those names nor the markers in its browser files (`e2e/web/skeleton.spec.ts::no secrets in the bundle`)
- [x] The existing `api` tests still pass from the new place (`pnpm e2e --project=api`)
- [x] `pnpm check` passes
- [ ] **(live)** Both Vercel projects build, and the page reaches the backend through the public link

---

## FE-8 Errors and the API client

Stories: US-9. Depends on: FE-1.

### `lib/api.ts`

```ts
api<T>(path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T>
apiFile(path: string): Promise<Blob>
```

- The mode decides the sign-in header. Owner: `Authorization: Bearer <token>`. Demo: no such header, even if an old session exists.
- **Owner without a token: do not send.** Throw `unauthenticated`. A request without the header would count as demo.
- A 401 in owner mode: refresh the session once and repeat once. Still 401: throw it.
- Time limits: 130 s for extract and classify, 30 s for the rest.
- A reply that is not the error envelope (Vercel's own error pages, no network) becomes one of the codes below.

| What happened | Code |
|---|---|
| No connection, DNS, CORS | `offline` |
| Our own time limit, or 504 without an envelope | `timeout` |
| 413 without an envelope | `too_large` |
| Any other reply without an envelope | `unreachable` |

`offline` and `unreachable` exist only in the browser.

### `lib/errors.ts`

`ApiError(code, message, action, retryAfter, items, status)`. One table gives each code its words: what happened, what was kept, what to do. The server's `message` is shown only for `invalid_input`.

| Action | Button |
|---|---|
| `retry` | **Try again** |
| `wait` | None: counts down, then continues by itself |
| `try_later`, `come_back_tomorrow` | None: says when, from `retry_after_seconds` |
| `sign_in` | **Sign in**, in a dialog, without leaving the page |
| `reload` | **Refresh** the list |
| `fix_input`, `scan_this_batch` | None: marks the field or row |
| `choose_duplicate_action`, `choose_replacement` | Handled by FE-5, FE-7 |
| `check_setup` | None. Owner: "Check the server's keys." Demo: "The demo is not available right now." |

- A `Notice` stays until it is closed or the action works. It never disappears by itself when it reports an error.
- `database_unavailable` says "Your batch is kept" only on the scan page. Elsewhere: "The library could not be reached."

### Checklist

- [x] Every code of parent section 5, and the two browser codes, has words and a button rule (`tests/errors.test.ts::every code is covered`)
- [x] Owner sends the token, demo sends none, even with an old session stored (`tests/api.test.ts::sign-in header per mode`)
- [x] Owner without a token throws and sends nothing (`tests/api.test.ts::owner never falls back to demo`)
- [x] A 401 refreshes once and repeats once, then stops (`tests/api.test.ts::one refresh`)
- [x] An HTML 502, a plain 413, a 504 and no network give the right codes (`tests/api.test.ts::replies without an envelope`)
- [x] `retry_after_seconds` is shown as minutes or a clock time (`tests/errors.test.ts::waiting time in words`)
- [x] An error is announced, stays, and its button works **(phone)** (`e2e/web/errors.spec.ts::notice stays until handled`)

---

## FE-2 Sign-in

Stories: US-1. Depends on: FE-8.

### Behaviour

- `/` shows the app's name, one sentence, **Sign in** and **Try demo**. A signed-in owner is sent to `/scan`.
- Sign-in form: email and password, `autocomplete="email"` and `current-password`. `signInWithPassword`. No sign-up link and no reset link: the owner resets the password in the Supabase dashboard.
- One Supabase client keeps the session: default storage (`localStorage`), automatic refresh. This is what keeps the owner signed in.
- The password is checked with a second client that stores nothing. `GET /api/taxonomy` then confirms the account, and only then is the session stored. So a reload or another tab never sees an account that is not the owner. A 403 ends that session again and says "This account is not the owner." If the library cannot be reached, nobody is signed in either.
- Messages: wrong details, too many tries, no connection. Never say whether the email exists.
- Without the two Supabase variables the sign-in button says that sign-in is not set up. The demo still works.

| Event | Draft |
|---|---|
| The owner taps **Sign out** | Asks first if a batch exists. Then signs out on this device (`scope: "local"`) and deletes the owner's drafts |
| The session ends by itself | **Kept.** Supabase sends the same `SIGNED_OUT` event for an expired session, so this event must never delete anything |
| Another account signs in | Drafts are stored per user ID, so it does not see them |

Signing out works without a connection: the local session and the drafts are removed anyway. The welcome screen is then shown in place, because `/` cannot be loaded. Other tabs of this browser are signed out too.

When another account signs in on an open page, the whole page starts anew: batch, genre list and messages.

### Checklist

- [x] Sign in, reload, still signed in **(phone)** (`e2e/web/auth.spec.ts::stays signed in`)
- [x] Wrong password and no connection give different, clear messages (`e2e/web/auth.spec.ts::sign-in errors`)
- [x] A 403 account is signed out again with its message (`e2e/web/auth.spec.ts::not the owner`)
- [x] An expired session keeps the draft; after sign-in the batch is back (`e2e/web/auth.spec.ts::expiry keeps the batch`)
- [x] **Sign out** asks when a batch exists, and deletes it, also without a connection (`e2e/web/auth.spec.ts::sign out clears the batch`)
- [x] An owner whose session ended never makes a demo request (`e2e/web/auth.spec.ts::no silent demo`)
- [x] The form works with the keyboard only and has no axe errors (`e2e/web/auth.spec.ts::accessible`)
- [ ] **(live)** The real account signs in on a phone and is still signed in the next day

---

## FE-3 Capture and drafts

Stories: US-2, US-6. Depends on: FE-8.

### Capture

- Two ways in: **Camera** and **Upload** (`accept="image/jpeg,image/png,image/webp"`, several at once). Dropping files on a laptop also works.
- Camera: dialog with live picture (`facingMode: environment`), **Capture**, a count, **Done**. It stays open for the next book. Start from `use-cover-camera.ts` of the old app, which already handles late replies and stopping the camera.
- No camera or no permission: say so and offer **Upload**.
- Counter: 24/30, demo 3/5. Extra covers are refused: "A batch holds 30. 4 covers were not added." The rest are added.
- Each cover shows its photo, with **Remove** and **Retake**. Retake keeps its place.
- Same photo twice: allowed. Two copies of a book are a real case.

### `lib/images.ts`

`prepare(file: Blob): Promise<Blob>`, one photo at a time, to spare phone memory.

1. Accept JPEG, PNG and WebP by content type. Others: "Use a JPG, PNG or WebP photo."
2. Decode with `createImageBitmap(file, { imageOrientation: "from-image" })`. Failure: "This photo could not be opened."
3. Scale so that the longest edge is at most 896 px. Never enlarge.
4. Draw on white (a transparent PNG would turn black). Export as JPEG, quality 0.8.
5. Over 600 KB: once more at 0.6. Still over: refuse.
6. Close the bitmap. The original file is not kept.

### Batch

```ts
type Batch = { id: string; phase: "collecting" | "scanning" | "review" | "saving"; rows: Row[]; job: Job | null }
type Row = {
  id: string; receipt: string; coverId: string
  read: "waiting" | "ok" | "unreadable" | "non_book" | "error"; error?: string
  title: string; author: string; publisher: string; copies: number; subgenreId: string | null
  sorted: boolean                                   // the AI or the user has dealt with the genre
  check: ("title" | "author" | "publisher" | "genre")[]   // highlighted fields
  match: Book | null                                // the same book in the Catalog
  action: "add_copy" | "skip" | null
}
type Job = { requestId: string; kind: "extract" | "classify"; rowIds: string[]; skipCache: boolean }
```

- `receipt` is made with the row and never changes, so a repeated save cannot count twice.
- There are at most two batches: `current` and `next`. Tapping **Scan** closes `current`. Covers captured after that go to `next`, with its own limit. When `current` is saved or discarded, `next` takes its place.

### `lib/drafts.ts`

Database `lkks`, version 1.

| Store | Key | Value |
|---|---|---|
| `batches` | `[owner key, "current" or "next"]` | The batch, without photos |
| `covers` | `[owner key, coverId]` | The prepared photo |
| `demo_books` | `id` | Demo Catalog (FE-9) |

- Owner key: `owner:<user id>` or `demo`. Nothing is read across keys.
- Text and photos are separate, so an edit does not write 30 photos again.
- Save 300 ms after a change, and at once when the page is hidden. Before any AI or save request, wait until the batch is stored.
- Ask once for `navigator.storage.persist()` with the first cover, so that the browser does not clear it.
- Storage full: the cover is not added, and the message says so. What was there stays.
- One tab at a time: `navigator.locks` with the owner key. A second tab shows "This batch is open in another tab."
- Photos without a row are deleted when the page opens.

### Choices made

- Photos that are still being added when **Scan** is tapped go to the next batch. `adding` tells the scan to wait for them.
- While photos are being added, the browser asks before it closes the page: the rest is not stored yet.
- A locked tab goes on by itself once the other tab is closed. Signing out in a locked tab also takes the batch away from the other one.
- A stored batch that cannot be read gives a message with **Try again**. Until then nothing can be added.
- **Remove** does not ask and has no **Undo**. A second tap within half a second is ignored.
- **Retake** opens the camera for one photo, and always offers **Upload** too.

### Checklist

- [x] Upload of JPG, PNG and WebP; a PDF and a broken photo are refused with their name **(phone)** (`e2e/web/capture.spec.ts::upload types`)
- [x] A 4000x3000 photo becomes 896x672 JPEG; a 500 px one is not enlarged; a rotated phone photo is upright; a transparent PNG is on white (`e2e/web/capture.spec.ts::prepared photo`)
- [x] The result is always under 600 KB, or refused (`e2e/web/capture.spec.ts::size limit`)
- [x] 30 for the owner, 5 for demo; extra ones are counted in the message (`e2e/web/capture.spec.ts::batch limit`)
- [x] Camera: capture two, close, and the camera light is off (every track stopped) **(phone)** (`e2e/web/capture.spec.ts::camera`)
- [x] Camera refused: message and **Upload** (`e2e/web/capture.spec.ts::no camera`)
- [x] Remove and retake; retake keeps the place (`e2e/web/capture.spec.ts::remove and retake`)
- [x] Reload with 30 covers: all are back, in order (`e2e/web/drafts.spec.ts::reload keeps photos`)
- [x] Owner and demo drafts never mix, nor two owners (`tests/drafts.test.ts::keys are apart`)
- [x] Storage full: nothing is lost and the message is shown (`tests/drafts.test.ts::full storage`)
- [x] A change just before the page closes is stored (`e2e/web/drafts.spec.ts::last change is kept`)
- [x] A second tab cannot change the batch (`e2e/web/drafts.spec.ts::second tab`)
- [x] Covers added during a scan go to the next batch (`tests/batch.test.ts::next batch`)
- [ ] **(live)** Camera, upload from the photo library and reload work on a real iPhone (Safari) and a real Android phone (Chrome)

---

## FE-4 Scan

Stories: US-3, US-6. Depends on: FE-3.

### `lib/scan.ts`

1. Put the `waiting` rows in groups, in order: at most 6 covers, and a request body of at most 4,128,768 bytes (4 MB less 64 KB), counting each photo as `4 * ceil(bytes / 3)`.
2. One group at a time: make the `job`, store the batch, `POST /api/extract`, apply the reply, clear the job.
3. Then one `classify` for every row that is not `sorted` and has any text. Rows that are `unreadable`, `non_book` or `error` are left out. Nothing to sort: skip it.
4. Go to `review`.

- A demo batch always fits in one extract: 5 x 600 KB is about 3.9 MB once encoded. This matters because every demo request uses one of the day's two.
- Requests are sequential. The free AI limit counts requests per minute.
- Progress: "Reading 12 of 30", then "Sorting 28 books", with a `<progress>` bar.
- **Stop**: the running request finishes and is applied, then the phase is `review`. The button says "Stopping…".
- In `review`, if some rows are `waiting` or not sorted, **Continue scan** goes on with exactly those.

### Applying a reply

| Extract `status` | `read` | Highlight |
|---|---|---|
| `ready` | `ok` | None |
| `needs_attention` | `ok` | A blank title, and each filled field below 0.75. If only the overall `confidence` is low: the title |
| `unreadable`, `non_book` | same | The title |
| `error` | `error` | The title, with the code's words |

| Classify result | Effect |
|---|---|
| `ready` | Genre set, `sorted` |
| `needs_attention` | Genre set, `sorted`, genre highlighted |
| `error` | No genre, `sorted`, genre highlighted |
| `duplicate.type` = `catalog` | `match` = the Book, and its genre |
| `duplicate.type` = `batch` | Ignored: the browser finds these itself (FE-5) |

### When a request fails

| Code | What the scan does |
|---|---|
| `rate_limited`, wait up to 60 s | Counts down and sends the **same** request again. After 3 minutes of waiting in total: stops |
| `unauthenticated` | Stops, opens sign-in, then continues by **Continue scan** |
| Everything else | Stops, keeps all rows, shows the notice |

- Sending the same `job` again uses the same `request_id`, photos and order, so an answer the server already has is not paid for twice. A new `request_id` is made only for a new job.
- After a definite refusal (any envelope except `rate_limited`) the job is cleared. After `offline`, `timeout` or `unreachable` it is kept, and **Continue scan** sends it again.
- Page opened with phase `scanning`: go to `review`, show "The scan was interrupted" and **Continue scan**. It never starts by itself.

### Checklist

- [x] 30 covers make 5 extract calls and 1 classify, in order (`e2e/web/scan.spec.ts::thirty covers`)
- [x] Groups respect both limits, also with six 600 KB covers; 5 demo covers always fit in one (`tests/scan.test.ts::groups`)
- [x] Progress moves per group and is announced **(phone)** (`e2e/web/scan.spec.ts::progress`)
- [x] **Stop** keeps what was read; **Continue scan** reads only the rest (`e2e/web/scan.spec.ts::stop and continue`)
- [x] Each extract and classify result gives the right state and highlights (`tests/batch-scan.test.ts::replies`)
- [x] `rate_limited` counts down and continues; it gives up after 3 minutes (`tests/scan.test.ts::waiting`)
- [x] `quota_exhausted` in group 3 keeps groups 1 and 2, and says when to come back (`e2e/web/scan.spec.ts::quota keeps results`)
- [x] A lost reply is asked for again with the same `request_id` and the same body; the AI runs once (`e2e/web/scan.spec.ts::lost reply`)
- [x] Reload in the middle: nothing read is lost, and **Continue scan** finishes (`e2e/web/scan.spec.ts::reload during a scan`)
- [x] One bad cover does not stop the others (`e2e/web/scan.spec.ts::bad cover alone`)
- [ ] **(live)** 30 real covers on a phone connection finish, and the time is noted

---

## FE-5 Review and save

Stories: US-4, US-5, US-6. Depends on: FE-3.

### Table

- One row per cover: photo (tap to enlarge), title, author, publisher, genre, sub-genre, copies, and the row's actions. A list with a header on wide screens, cards on phones, from one markup.
- Above it: "28 books, 4 to check, 2 duplicates". Each number jumps to the first such row.
- Highlighted fields have an icon and words, such as "Check the title". Editing a field removes its highlight.
- `unreadable`: "This cover could not be read. Retake it or type it in." `non_book`: "This does not look like a book."
- Genre and sub-genre are two `<select>`s. Changing the genre clears the sub-genre. Choosing a sub-genre sets `sorted`.
- Row actions: **Re-sort**, **Retake**, **Remove** (with **Undo** until the next action).
- Text limits as in the contract: 1,000 characters. Copies: whole number, 1 to 1,000,000.

| Action | Does |
|---|---|
| Edit title, author or publisher | Keeps the genre. Clears `match` and `action`, since it is a different book now |
| **Re-sort** | One `classify` with this row and `skip_cache: true`. Needs a title |
| **Retake** | New photo, one `extract` with `skip_cache: true`, then one `classify` with `skip_cache: true`. Replaces text, genre and decision. Keeps `receipt` and place |
| **Discard batch** | Asks first. Deletes rows and photos |

Re-sort and Retake use the same `job` rules as FE-4, one at a time. If they fail, the row stays as it was.

### Duplicates

- In the Catalog: `match` is set.
- In this batch: an earlier row has the same identity, by `lib/match.ts`. This is worked out from the rows each time, never stored, so edits and removals are always right. Blank titles never match.
- `lib/match.ts` copies `book_match`: the whitespace class of BACKEND-SPEC ("Matching"), written out, with the colon, then trim and lower case. Keeps other punctuation and accents.
- A duplicate shows what it equals ("Already in the Catalog, 2 copies" or "Same as row 3") and asks for **Add copy** or **Skip**. Nothing is chosen in advance.
- With a Catalog match the genre is that Book's, and cannot be changed here.
- A row that stops being a duplicate loses its decision.

### Save

- Blocked while any row that is not skipped: is `waiting`, has a blank title, no sub-genre, wrong copies, or is an undecided duplicate. The button stays active: tapping it lists the reasons and moves to the first such row.
- Sends every row except **Skip**. `duplicate_action` is `add_copy` only for rows that are duplicates at that moment.
- Every row is skipped: no request; the batch is discarded after asking.
- Phase `saving`, stored first, then `POST /api/books/save`.

| Answer | Effect |
|---|---|
| 200 | "12 books added, 3 copies added." Batch and photos are deleted; `next` takes its place |
| 200 with `already_saved` | Also: "2 were saved earlier." |
| `duplicate` | `match` is set for the listed receipts, back to `review`, go to the first |
| `not_found` | A genre was deleted: load the list again, clear the missing genres, back to `review` |
| Other 4xx | Back to `review` with the notice |
| `offline`, `timeout`, `unreachable`, any 5xx | **Unknown result.** The rows are locked and only **Try again** is offered |

Why locked: the save may have worked. If the owner edited a row now, the next save would answer `already_saved` and the edit would be lost without a word. **Try again** sends the same rows and gets a clear answer. Opening the page in phase `saving` shows the same state.

### Checklist

- [x] Doubtful, unreadable and unsorted rows are highlighted with words; an edit clears the field's highlight **(phone)** (`e2e/web/review.spec.ts::highlights`)
- [x] All fields can be edited and survive a reload (`e2e/web/review.spec.ts::edits survive`)
- [x] A title edit keeps the genre; **Re-sort** changes it with `skip_cache` (`e2e/web/review.spec.ts::re-sort`)
- [x] **Retake** replaces the row's text and keeps its receipt; a failed one changes nothing (`e2e/web/review.spec.ts::retake`)
- [x] `match.ts` gives the same as the backend for every listed space, accents and punctuation (`tests/match.test.ts::same as the database`)
- [x] Batch duplicates follow edits and removals, also for three equal rows (`tests/batch-review.test.ts::duplicates`)
- [x] A decision is required for each duplicate; **Add copy** raises copies, **Skip** sends nothing **(phone)** (`e2e/web/review.spec.ts::duplicate decisions`)
- [x] Every blocking reason stops the save and is named (`tests/batch-review.test.ts::what blocks a save`)
- [x] Save: books are in the Catalog, the draft and photos are gone (`e2e/web/save.spec.ts::save`)
- [x] The reply is lost: rows are locked, **Try again** works, copies are not doubled (`e2e/web/save.spec.ts::lost reply`)
- [x] Reload during a save leads to the same state (`e2e/web/save.spec.ts::reload during a save`)
- [x] The Catalog changed meanwhile: 409 marks the rows and saves nothing (`e2e/web/save.spec.ts::new duplicate`)
- [x] A genre deleted meanwhile is asked for again (`e2e/web/save.spec.ts::missing genre`)
- [x] Review works with the keyboard only and has no axe errors (`e2e/web/review.spec.ts::accessible`)

---

## FE-6 Catalog screen

Stories: US-7. Depends on: FE-8.

### Behaviour

```ts
interface CatalogSource {
  list(filter: Filter): Promise<BookPage>
  edit(id: string, changes: BookChanges): Promise<Book>
  remove(id: string): Promise<void>
  exportCsv?(filter: Filter): Promise<Blob>   // not in demo
}
```

- Genre tabs, then sub-genre buttons of the chosen genre, search box, sort (title, copies), results, pages.
- All of this lives in the page's URL (`q`, `genre_id`, `subgenre_id`, `sort`, `page`), so Back, reload and a bookmark work. Any change of filter goes to page 1.
- Search waits 300 ms after typing. A newer request cancels the older one, so an old answer never replaces a newer one.
- Each Book: title, author, publisher, genre and sub-genre, copies. A list on wide screens, cards on phones. Blank author or publisher stays blank.
- Nothing found: says which filters are on, with **Clear filters**. Empty Catalog: a link to Scan.
- A genre in the URL that no longer exists: shown as no filter.
- Tap a Book: dialog with all fields, **Save** and **Delete**. Only changed fields are sent.

| Answer to an edit | Effect |
|---|---|
| `duplicate` | "This book is already in the Catalog", with that Book's copies. The dialog stays open |
| `not_found` | "This book was deleted." Closes and loads the list again |
| Other errors | The dialog stays open with what was typed |

- Delete asks first and names the title and the number of copies.
- After a change the list is loaded again. If the page is now empty, the server gives the last page.
- Above the list the copies count first, as that is how many books stand on the shelves: "You have 12 books", and smaller "9 different titles. Some have several copies." With filters: "12 books found".
- **Export CSV** uses the current filters. It is fetched with the sign-in header and then saved as `catalog.csv`: a plain link would have no header.
- Typing in the search box makes one place in the history until the box loses the focus, Enter is pressed or another filter changes.
- With a genre in the URL, the books are asked for only once the genre list is there.
- After a genre change, `not_found` says "This book or its new genre was deleted.", because the server does not say which.
- A dialog closed while it sends does not stop the request. The result is told at the top of the page.
- **Back** with the dialog open changes the list behind it and keeps the dialog, so that typed text is not lost.

### Checklist

- [x] Genre, sub-genre, search and sort combine, and are in the URL; Back and reload keep them (`e2e/web/catalog.spec.ts::filters in the URL`)
- [x] `100%_` and quotes are found literally (`e2e/web/catalog.spec.ts::literal search`)
- [x] A slow old answer does not replace a newer one (`e2e/web/catalog.spec.ts::newest answer wins`)
- [x] 60 books: pages, and the last page after a delete (`e2e/web/catalog.spec.ts::pages`)
- [x] Edit fields, genre and copies; only changes are sent **(phone)** (`e2e/web/catalog.spec.ts::edit`)
- [x] Editing into another Book gives the message and keeps the text (`e2e/web/catalog.spec.ts::edit into a duplicate`)
- [x] Delete asks, names title and copies, and Cancel keeps the Book (`e2e/web/catalog.spec.ts::delete`)
- [x] Export downloads the filtered rows as `catalog.csv` (`e2e/web/catalog.spec.ts::export`)
- [x] Empty and no-result states (`e2e/web/catalog.spec.ts::nothing to show`)
- [x] Keyboard only, and no axe errors (`e2e/web/catalog.spec.ts::accessible`)
- [ ] **(live)** The download works on an iPhone

---

## FE-7 Genre editor

Stories: US-8. Depends on: FE-8.

### Behaviour

- Owner only. Genres as cards, each with its sub-genres in display order.
- One change at a time, sent at once with `POST /api/taxonomy`. The reply is the new list and replaces the old one everywhere. There is no separate Save.
- Add a genre: its name and its first sub-genre. Add a sub-genre. Rename in place: Enter saves, Escape cancels.
- Order with **Up** and **Down** buttons: they work on phones and with a keyboard. Focus stays on the moved item.
- Names: 1 to 120 characters. A used name gives `invalid_input`: "This name is already used", beside the field.
- **Delete** asks first. With `genre_in_use`, the same dialog then asks where to move the books: a list without the genre or sub-genre being deleted. The second request has `move_books_to`.
- The last genre, and the last sub-genre of a genre, have no **Delete**, with the reason in words.
- `not_found`: another tab changed it. Load the list again and say so.
- **Save** always sends the name, also an unchanged one: after a lost answer the name on the screen may be the old one.
- Rows of an open batch whose sub-genre was deleted lose it and are highlighted.

### Checklist

- [x] Add, rename and reorder genres and sub-genres; the new order is in the Catalog tabs **(phone)** (`e2e/web/genres.spec.ts::changes`)
- [x] A used name is refused beside its field, and the text stays (`e2e/web/genres.spec.ts::used name`)
- [x] Deleting an empty one asks once; a used one asks where to move the books, and they are there afterwards (`e2e/web/genres.spec.ts::delete and move`)
- [x] The place being deleted is not offered as a target (`e2e/web/genres.spec.ts::targets`)
- [x] The last ones cannot be deleted (`e2e/web/genres.spec.ts::keep one`)
- [x] An open batch notices a deleted genre (`e2e/web/genres.spec.ts::open batch`)
- [x] Demo has no menu entry, and `/genres` sends it to `/scan` (`e2e/web/genres.spec.ts::owner only`)
- [x] Keyboard only, and no axe errors (`e2e/web/genres.spec.ts::accessible`)

---

## FE-9 Demo mode

Stories: US-10, US-11. Depends on: FE-4, FE-5, FE-6.

### Behaviour

- **Try demo** on `/` sets the mode, which is remembered in `localStorage`. An owner session always wins over it.
- The same Scan and Catalog screens, with these differences:

| | Demo |
|---|---|
| Batch | 5 covers |
| Duplicates with the Catalog | Found in the demo Catalog by `lib/match.ts`, after each classify and when saving |
| Save | Into `demo_books` in this browser. No `/api/books` request of any kind |
| Catalog | The demo version of `CatalogSource`: same filters, sort, pages, edit and delete rules |
| Export, Genres | Not offered |

- Saving follows the same rules as the server: all or nothing in one IndexedDB transaction, `add_copy` adds to the match and keeps its genre, a known receipt changes nothing.
- Always visible on the Scan screen, before the first photo is sent: "Photos are sent to Google to be read. On its free plan, Google may use them to improve its products. Do not photograph anything private. Your results stay in this browser."
- Also: "The demo allows 2 batches a day." Before **Retake** or **Re-sort**: "This uses one of today's two tries."
- `demo_limit_reached`: everything stays, and it says when the next day starts. Rows can still be typed in and saved.
- **Retake** and **Re-sort** ask first, with that sentence. A Retake counts as one reading and one sorting. If only the sortings are used up, the new text is kept and the genre is chosen by hand.
- The demo Catalog is one record in `demo_books`, so that a save changes everything or nothing. Receipts stay in it after a delete, as on the server.
- A Book whose genre the owner deleted since then keeps the name it had, and can get another one in the Catalog.
- **Leave demo** asks first, then deletes the demo draft and demo Catalog, like signing out.

### Checklist

- [x] Try demo to a saved book without signing in; a reload keeps it **(phone)** (`e2e/web/demo.spec.ts::from photo to Catalog`)
- [x] No request carries a sign-in header, and none goes to `/api/books` (`e2e/web/demo.spec.ts::no owner calls`)
- [x] The Google notice is there before the first scan (`e2e/web/demo.spec.ts::notice first`)
- [x] The sixth cover is refused (`e2e/web/demo.spec.ts::five covers`)
- [x] One batch uses one extract and one classify; the third batch of the day shows the limit and loses nothing (`e2e/web/demo.spec.ts::daily limit`)
- [x] Scanning the same book again asks **Add copy** or **Skip** (`e2e/web/demo.spec.ts::duplicate`)
- [x] The demo Catalog filters, sorts, edits, refuses a duplicate edit and deletes as the server does (`tests/demo-catalog.test.ts::same rules`)
- [x] A save that fails halfway leaves nothing; a repeated one doubles nothing (`tests/demo-catalog.test.ts::all or nothing`)
- [x] Signing in hides demo data and does not mix it; **Leave demo** deletes it (`e2e/web/demo.spec.ts::apart from the owner`)
- [ ] **(live)** The third demo batch is refused on the public link, from a phone

---

## Whole journey

One test walks through everything against the real backend: sign in, add covers, scan, fix a doubtful row, decide a duplicate, save, find the book, edit it, export, rename a genre, sign out.

- [x] Owner's whole journey **(phone)** (`e2e/web/journey.spec.ts::owner`)
- [x] A batch of 30 with edits, a reload in the middle and a save (`e2e/web/journey.spec.ts::full batch`)

---

## Traceability

| Story | Frontend features | Tests |
|---|---|---|
| US-1 | FE-2 | `auth.spec.ts` |
| US-2 | FE-3 | `capture.spec.ts` |
| US-3 | FE-4 | `scan.spec.ts`, `scan.test.ts` |
| US-4 | FE-5 | `review.spec.ts`, `save.spec.ts` |
| US-5 | FE-5 | `review.spec.ts::duplicate decisions`, `batch-review.test.ts::duplicates`, `save.spec.ts::new duplicate` |
| US-6 | FE-2, FE-3, FE-4, FE-5 | `drafts.spec.ts`, `drafts.test.ts`, `auth.spec.ts::expiry keeps the batch` |
| US-7 | FE-6 | `catalog.spec.ts` |
| US-8 | FE-7 | `genres.spec.ts` |
| US-9 | FE-8 | `errors.test.ts`, `api.test.ts`, `errors.spec.ts` |
| US-10 | FE-9 | `demo.spec.ts`, `demo-catalog.test.ts` |
| US-11 | FE-9, and the backend | `demo.spec.ts::no owner calls`, `api.test.ts::sign-in header per mode` |

## Decisions where the PRD is silent

| Decision | Why |
|---|---|
| The batch is closed once **Scan** is tapped, until it is saved or discarded | The PRD sends captures during a scan to the next batch. One rule for the whole time is simpler than two |
| An uncertain save locks the rows until it is clear | Otherwise an edit could be lost without a word |
| An expired session keeps the draft; only **Sign out** deletes it | Losing 30 photos to an expired session is worse than keeping them on the owner's own device |
| One tab at a time may change a batch | Two tabs would overwrite each other and pay for the AI twice |
| No CSV export in demo | The PRD gives demo only a Catalog in the browser |
| **Leave demo** deletes demo data | The same promise as signing out, on a computer that may be shared |
| No password reset screen | One owner, who can reset it in Supabase |
| The old app's Copy Text, .txt and .md export are left out | Not in the PRD |

## Left for live checks

| Check | Needs |
|---|---|
| Sign-in that lasts, with the real account (FE-2) | Real Supabase project |
| Camera, photo library, drafts and download on iPhone and Android (FE-3, FE-6) | Real phones, and HTTPS |
| 30 real covers: time and reading quality (FE-4) | Real Gemini |
| Both projects build; 4 MB and slow requests pass Vercel's rewrite (FE-1) | Vercel |
| Third demo batch refused on the public link (FE-9) | Vercel, real Supabase |
