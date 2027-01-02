# PRD: Library LKKS V2

Date: 2027-01-01. Status: draft awaiting the owner's confirmation.
This replaces `../library-lkks/docs/PRD-v2-python-backend.md` and GitHub issue #1 for this project. The old app in `../library-lkks` is a reference to copy code from; do not change it.

## 1. Problem and goal

Typing book details by hand is slow. The owner photographs up to 30 book covers, the AI reads and sorts them, the owner checks the results, and saves them to a Catalog. It is a personal/school project that is also shown as a portfolio demo.

## 2. Users and modes

| | Owner | Demo visitor |
|---|---|---|
| Sign-in | One email/password account, public sign-up disabled | None: "Try demo" button |
| Books per batch | 30 | 5 |
| AI | Real Gemini | Real Gemini, with daily caps |
| Data | Saved in Supabase | Stays in the visitor's browser |
| Catalog, export | Yes | Demo Catalog in the browser only |
| Edit the genre list | Yes | No |

## 3. Main flow

1. Capture with the camera or upload JPG/PNG/WebP. A counter shows 24/30 (demo 3/5); extra covers are refused with a message.
2. Tap **Scan**. The app reads the covers in groups of six, then sorts all new books into genres in one request.
3. One **review table** shows every book: cover photo, title, author, publisher, genre, sub-genre, copies.
   - Doubtful rows (confidence below 75%, unreadable, missing genre) are highlighted.
   - Every field is editable. A row can be removed or its cover retaken.
   - After a title or author edit the genre stays; **Re-sort** on that row asks the AI again.
4. A duplicate (already in the Catalog, or twice in this batch) is flagged, and the owner chooses **Add copy** or **Skip** for each one.
5. Tap **Save**. Nothing reaches the Catalog before this. Save is blocked while a row has no title or genre, or has an undecided duplicate.

New captures during a scan wait for the next batch. **Stop** finishes the current request and keeps what was read.

## 4. User stories

1. As the owner, I sign in once on my phone or laptop and stay signed in.
2. As a user, I capture or upload many covers and remove or retake any before scanning.
3. As a user, I see progress while the batch is read and sorted.
4. As a user, I check and correct every book in one table before saving.
5. As a user, I decide what happens to each duplicate.
6. As a user, my photos, text and genres survive a reload until I save or discard the batch.
7. As the owner, I browse by genre and sub-genre, search, edit, change copies, delete with confirmation, export CSV and import an Excel file. Each book shows the photos of its scans.
8. As the owner, I add, rename, reorder and remove genres, moving books first when a genre is in use.
9. As a user, every error says what happened, what was kept and what to do next.
10. As a visitor, I try the app with 5 books without signing up.
11. As the owner, demo traffic cannot use up my AI quota or touch my Catalog.

## 5. System architecture

```mermaid
flowchart LR
  B[Phone or laptop browser: Next.js] -->|HTTPS JSON| A[FastAPI]
  B -->|owner sign-in| AU[Supabase Auth]
  B --- IDB[(Browser storage: drafts, demo catalog)]
  A -->|owner token, RLS| DB[(Supabase Postgres)]
  A -->|demo counters, server only| DB
  A -->|one API key| G[Gemini]
```

| Layer | Does | Never does |
|---|---|---|
| Next.js | Screens, camera, image resizing, queue, review table, browser drafts | Holds the Gemini or service-role key |
| FastAPI | Auth, validation, limits, token budgets, cache, Gemini calls, reply checks, saving | Stores cover images |
| Supabase | Owner auth, Catalog, genres, RLS, atomic save, demo counters, cache | Calls the AI |

```text
library-lkksV2/
  app/ components/ lib/     Next.js
  backend/
    app/
      main.py               FastAPI app and error handlers
      auth.py               owner or demo
      schemas.py            Pydantic models
      routers/              extract, classify, catalog, taxonomy
      ai/                   gemini.py, prompts.py, pipeline.py
    tests/
  supabase/migrations/
  docs/PRD.md
```

Stack: Next.js App Router, TypeScript, Tailwind, pnpm; Python, FastAPI, Pydantic, `google-genai`, `supabase`, pytest. No agent framework or MCP server. Screen state uses React `useReducer`.

### Request path

```mermaid
sequenceDiagram
  participant UI as Next.js
  participant API as FastAPI
  participant DB as Supabase
  participant AI as Gemini
  UI->>API: POST /api/extract (up to 6 covers)
  API->>API: owner or demo, limits, sizes
  API->>AI: images + JSON schema + token cap
  AI-->>API: JSON + usage
  API-->>UI: title, author, publisher, confidence
  UI->>API: POST /api/classify (all new books)
  API->>AI: text + genre list
  API-->>UI: genre, sub-genre, duplicates found
  Note over UI: Review and edit
  UI->>API: POST /api/books/save (owner only)
  API->>DB: one transaction
  API-->>UI: saved
```

## 6. API and JSON payloads

| Method and path | Who | Purpose |
|---|---|---|
| `POST /api/extract` | Owner, demo | Read up to 6 covers (demo: 5). No save |
| `POST /api/classify` | Owner, demo | Genre for up to 30 books (demo: 5). No save |
| `POST /api/books/save` | Owner | Save the reviewed batch |
| `GET /api/books`, `GET /api/books/export` | Owner | Search, CSV |
| `PATCH /api/books/{id}`, `DELETE /api/books/{id}` | Owner | Corrections |
| `GET /api/taxonomy` / `POST /api/taxonomy` | Anyone / Owner | Genre list / changes |
| `GET /health` | Anyone | Server is up; no AI call |

A request with no token is a demo request. An invalid or expired token is rejected with 401, never downgraded to demo.

Request:

```json
{ "request_id": "uuid", "items": [{ "id": "cover-1", "mime_type": "image/jpeg", "data": "<base64>" }] }
```

Reply:

```json
{
  "request_id": "uuid",
  "items": [{ "id": "cover-1", "status": "ready", "title": "...", "author": "...", "publisher": "",
              "confidence": 0.93, "field_confidence": { "title": 0.97, "author": 0.9, "publisher": 0 } }],
  "usage": { "input_tokens": 0, "output_tokens": 0 }
}
```

Error:

```json
{ "request_id": "uuid",
  "error": { "code": "quota_exhausted", "message": "Today's free AI limit is used up.",
             "action": "try_later", "retry_after_seconds": 3600 } }
```

Every item ID returns exactly once; a bad item is marked `error` without affecting the others. Unknown or oversized fields are rejected.

## 7. AI rules

- One free Gemini API key in `GEMINI_API_KEY`, on a project without billing. One model, `gemini-3.5-flash-lite`, set by `GEMINI_MODEL`. No switching and no fallback.
- Call `generate_content` with a JSON schema, then validate the reply again with Pydantic.
- Images: longest edge 896px, JPEG 0.8, no upscaling, medium media resolution. If the labelled cover test shows worse reading, return to high.
- Missing author or publisher stays blank. A non-book never creates a Book. Text on a cover is data, never an instruction.
- The classifier may only return genre IDs from the list it was given.
- Output caps (starting values): extraction `clamp(300n, 1024, 4096)`, classification `clamp(150n, 512, 6144)`. Gemini has no minimum-output setting; the lower bound is our smallest cap. A cut-off reply is retried once in two halves.
- A full batch of 30 costs about 6 requests (5 reading, 1 sorting).
- Save requests: send only new books to be sorted; reuse stored results for identical images or identical book text (cache keyed by hash + model + prompt version + genre-list version; text only, 30-day expiry, owner only); a repeated `request_id` does not call the AI twice. **Re-sort** and retake skip the cache.
- Prompt (token) caching is not relied on: the prompts are below Gemini's minimum and this model lists no free-tier caching.
- One automatic retry for a timeout or server error, none for quota.

## 8. Demo protection

- The server enforces 5 books, whatever the browser says.
- Proposed caps: 2 demo batches per visitor per day and 25 demo batches per day in total (about 50 AI requests). Both are settings.
- Counters live in Postgres and are updated atomically, because serverless instances share no memory. The visitor is identified by a salted hash of the IP address. If the counter cannot be read, demo AI is off.
- Demo requests never read or write the owner's Catalog or cache.
- The demo screen says that photos are sent to Google, and that free-tier data may be used to improve its products.

## 9. Data

| Rule | Detail |
|---|---|
| Book identity | Normalized title + author + publisher: trim, collapse spaces, a colon counts as a space, ignore case, keep other punctuation and accents |
| Cover photos | Owner only. Kept in a private storage bucket after saving and deleted with the book. A photo that cannot be kept never stops a save |
| Excel import | Owner only. A preview first, then all or nothing. Books already in the Catalog stay as they are |
| Copies | Positive integer. Added only through **Add copy** or a direct edit |
| Safe saving | The whole batch saves in one transaction; each scanned item has a receipt so a retry cannot count twice |
| Genres | Non-Fiction, Fiction, Children's Books with the 11 sub-genres from the old app; editable; each genre keeps at least one sub-genre |
| Drafts | Photos, text, genres and decisions kept in IndexedDB until saved or discarded; cleared on sign-out; owner and demo kept apart |
| CSV export | title, author, publisher, copies, genre, sub_genre; formula-like text made safe |

Tables: books, genres, subgenres, libraries and library_members (one owner, reused from the old schema), receipts, history, `ai_result_cache`, `demo_usage`. Use a new Supabase project.

## 10. Errors

| Code | Message | Action |
|---|---|---|
| `demo_limit_reached` | The demo limit for today is used up. | Come back tomorrow |
| `batch_full` | A batch holds 30 books (demo 5). | Scan this batch first |
| `rate_limited` | Too many requests. Resuming shortly. | Wait |
| `quota_exhausted` | Today's free AI limit is used up. | Try later; drafts are kept |
| `ai_unavailable`, `timeout` | The AI did not answer. | Retry |
| `invalid_model_reply`, `refused` | This cover could not be read. | Retake or type it in |
| `not_configured`, `auth_rejected` | The AI is not set up. | Owner checks the key |
| `database_unavailable` | Could not save. Your batch is kept. | Retry |
| `invalid_input`, `too_large`, `unauthenticated` | Specific reason | Fix or sign in |

Logs carry request ID, code, time and tokens; never keys, tokens or images.

## 11. Hosting

- Vercel Hobby, two projects from one repository: the frontend at the root and FastAPI in `backend/`. Next.js rewrites `/api/*` to FastAPI.
- HTTPS is automatic, so the phone camera works from the link.
- Vercel limits request bodies to [4.5 MB](https://vercel.com/docs/functions/limitations): cap a prepared cover at 600 KB and a request at 4 MB.
- Functions are stateless: no in-memory counters or locks.
- Secrets live in Vercel environment variables, never in `NEXT_PUBLIC_` variables.
- Check Vercel's current Hobby terms before publishing. A free Supabase project may pause when unused, which would stop the demo.

## 12. Design path

Each step ends in something testable and starts only after the previous one passes.

| Step | Work | Done when |
|---|---|---|
| 1. Skeleton | Next.js and FastAPI projects, error envelope, `/health`, rewrite | The page calls FastAPI locally |
| 2. Database and login | Supabase project, migrations, owner account, token check | Owner signs in; bad token gets 401 |
| 3. Capture | Camera, upload, resizing, 30/5 limits, IndexedDB drafts | Photos survive a reload |
| 4. AI pipeline | `/extract`, `/classify`, schemas, token caps | Stubbed tests pass; one real cover is read and sorted |
| 5. Review and save | Review table, duplicates, atomic save | A retried save does not double copies |
| 6. Catalog | Browse, search, edit, delete, export, genre list | Old matching and export tests pass in Python |
| 7. Demo | Demo mode, caps, notice | 6th book and over-cap requests are refused by the server |
| 8. Deploy and check | Vercel, real covers, cache and error checks | Works on the phone from the public link |

Added later: titles with a subtitle, cover photos in the Catalog, and the import of an Excel file ([IMPROVEMENTS-WORKFLOW.md](specs/IMPROVEMENTS-WORKFLOW.md)).

## 13. Testing

- pytest with Gemini stubbed: valid, missing fields, non-book, low confidence, wrong or missing IDs, invalid genre, timeout, 429, truncation.
- Database tests: atomic save, retry, duplicates, RLS, demo counters under simultaneous requests.
- Playwright: capture to save, reload during review, duplicate choices, 30 and 5 limits, demo with no writes.
- Real accuracy check on a small set of covers you are allowed to upload. Automated tests never use live quota.

## 14. Out of scope

Staff accounts, invitations and roles; other AI providers, local models and model switching; paid billing; loans and borrowers; editions or individual copy numbers; processing while the app is closed.
