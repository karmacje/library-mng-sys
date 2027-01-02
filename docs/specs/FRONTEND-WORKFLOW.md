# Frontend build workflow: parallel feature agents

One agent builds the shared foundation. Then one implementation agent per feature, all running at once. Each one builds its feature, hands it to a tester, fixes what the tester finds, and pushes to `prototype` by itself.

| Role | Model | Does |
|---|---|---|
| Implementation agent | Opus 5.6, high effort | Builds one feature with its unit tests, fixes findings, pushes |
| Tester (its sub-agent) | Sonnet 5.6, medium effort | Uses the screens in a real browser, writes and runs the Playwright tests, tries to break the feature as a real user would. Edits only the feature's tests |
| Coordinator (the session that starts the agents) | | Starts each stage, checks the result on `prototype`, does the final check |

Specs: [PARENT-SPEC.md](PARENT-SPEC.md) (contract), [FRONTEND-SPEC.md](FRONTEND-SPEC.md) (how). This file wins over FRONTEND-SPEC on build order, file names, ownership and interfaces. The backend had its own file: [WORKFLOW.md](WORKFLOW.md).

## Stages

| Stage | Agents | Starts when |
|---|---|---|
| 1 Foundation | One: FE-1, FE-8 and the shared code below | The specs are on GitHub |
| 2 Features | Six at once: FE-2, FE-3, FE-4, FE-5, FE-6, FE-7 | Stage 1 is on `prototype` and its checks pass |
| 3 Demo and journey | Two at once: FE-9, and the whole journey | All of stage 2 is on `prototype` |
| 4 Final check | The coordinator | Stage 3 is on `prototype` |

FE-4 and FE-5 do not wait for FE-3: the foundation already stores and loads a batch, and tests can start from a stored one.

## Stage 1: what the foundation must leave behind

Everything in FE-1 and FE-8 of the spec, and:

- **Working**, in a simple form that the owner named below completes: `lib/session.tsx`, `lib/taxonomy.tsx`, `lib/batch.ts`, `lib/drafts.ts` and `lib/use-batch.tsx` (load, store, delete).
- **Stubs that compile** for every other file in the next table, with the signatures of "Agreed interfaces". A stub component shows nothing.
- `app/(app)/layout.tsx` with the session, genre and batch providers, and `app/(app)/scan/page.tsx` with `DemoNotice`, `Capture`, `Scan` and `Review` in place. Each of these decides by itself whether to show. Nobody else needs to edit these two files.
- All packages. Nobody adds a package later, so the lock file does not conflict. Geist comes from the `geist` package (1.10.0), so a build needs nothing from Google.
- The test helpers:

| Helper | Does |
|---|---|
| `e2e/web/helpers.ts`: `test` | Resets the backend before each test. Fails on a request to any host but `127.0.0.1`, and on a console error the test did not expect |
| `signIn(page)`, `startDemo(page)` | Put the page in a mode without going through the sign-in screen |
| `seedBatch(page, batch, photos)` | Stores a batch, so that a test can start at any phase |
| `photo({ width, height, type, text })` | Makes a test photo |
| `POST /__test/ai` in `e2e_server.py` | Queues what the fake Gemini does next |
| `GET /__test/ai` | How many times the fake Gemini was called |

The fake Gemini answers `ready` for every cover, which is not enough for these screens. One queued entry is one call:

```json
{ "rows": [{}, { "status": "unreadable", "title": "" }, { "confidence": 0.5 }], "error": null, "delay_ms": 0 }
```

`rows` changes the automatic answer by position, because the browser makes the IDs. `error` is a code from section 5 of the parent spec. `/__test/reset` also empties the queue and the count.

- The commands in `README.md`, `BACKEND-SPEC.md` and `WORKFLOW.md` corrected, since Playwright moves from `e2e/package.json` to the root.

## Who owns which files

Edit only your own files. If a shared file really needs a change, make it as small as possible, in its own commit, and push it at once.

| Feature | Owns | Vitest, in `tests/` | Playwright, in `e2e/web/` |
|---|---|---|---|
| FE-1, FE-8 | Everything not named below | `errors`, `api` | `skeleton`, `errors` |
| FE-2 | `app/page.tsx`, `components/auth/`, `lib/session.tsx` | none | `auth` |
| FE-3 | `components/capture/`, `lib/images.ts`, `lib/drafts.ts`, `lib/use-batch.tsx`, `lib/batch.ts` | `drafts`, `batch` | `capture`, `drafts` |
| FE-4 | `components/scan/`, `lib/scan.ts`, `lib/batch-scan.ts` | `scan`, `batch-scan` | `scan` |
| FE-5 | `components/review/`, `lib/match.ts`, `lib/save.ts`, `lib/batch-review.ts` | `match`, `batch-review` | `review`, `save` |
| FE-6 | `app/(app)/catalog/`, `components/catalog/`, `lib/catalog-source.ts` | none | `catalog` |
| FE-7 | `app/(app)/genres/`, `components/genres/`, `lib/taxonomy.tsx` | none | `genres` |
| FE-9 | `components/demo/`, `lib/demo-catalog.ts` | `demo-catalog` | `demo` |
| Journey | nothing else | none | `journey` |

- Tests are `tests/<name>.test.ts` and `e2e/web/<name>.spec.ts`, with the titles the spec's checklists give.
- In stage 3 the owners of stage 2 are done. FE-9 may then edit any file, in small commits. The journey agent reports bugs in other features to the coordinator, or fixes them when the fix is a few lines.
- Nobody edits `backend/app/` or `supabase/`. A bug found there goes in your last message.

## Agreed interfaces

Build against these from the start, even while the other side is still a stub.

- **Session** (`lib/session.tsx`): `useMode()` for screens; `getMode()`, `getToken()` and `refreshToken()` for `lib/api.ts`; `useOwnerKey()` gives `owner:<user id>`, `demo` or `null`. Demo is remembered in `localStorage` as `lkks-mode` = `demo`.
- **Sign-in dialog** (`components/auth/`): `SignIn`, used by `/` and by the **Sign in** button of an error. `AccountButton`, used by the menu.
- **Genres** (`lib/taxonomy.tsx`): `useTaxonomy()` returns `{ genres, reload, replace }`. There is one list for the whole app. The review table, the Catalog and the editor all read it. After a change FE-7 calls `replace(newList)`.
- **Batch** (`lib/batch.ts`): the types of the spec, `State = { current: Batch; next: Batch | null }`, and `reduce(state, action)`, which passes each action through the capture, scan and review reducers. A reducer returns the same state for an action it does not know. So FE-3, FE-4 and FE-5 never edit the same reducer.
- **Deleted genres**: the batch provider sends `{ type: "genres", subgenreIds }` whenever the list changes. `lib/batch.ts` clears and highlights rows whose sub-genre is gone.
- **Batch in the browser** (`lib/use-batch.tsx`): `useBatch()` returns `{ state, dispatch, stored, getPhoto, putPhoto, clear, locked }`. `await stored()` before every AI or save request.
- **AI requests** (`lib/scan.ts`): `extract(job, covers, options)` and `classify(job, items, options)` send one job, wait out `rate_limited`, and return the result items or throw an `ApiError`. They do not touch the batch. FE-5 uses them for **Retake** and **Re-sort**, and sends an action only after success, so a failure changes nothing. Item IDs are row IDs. FE-4 pushes this file first.
- **Save** (`lib/save.ts`): `saveRows(rows)` returns the result per receipt or throws an `ApiError`. FE-9 adds the demo version with the same signature.
- **Catalog** (`lib/catalog-source.ts`): the spec's `CatalogSource`, and `useCatalogSource()`, which picks by mode. FE-9 puts the demo version in `lib/demo-catalog.ts`.

## What stage 1 left behind

The choices made where the specs leave room. Imports start with `@/`, as in `@/lib/batch`.

| File | Gives |
|---|---|
| `components/capture/capture.tsx`, `components/scan/scan.tsx`, `components/review/review.tsx`, `components/demo/demo-notice.tsx` | `Capture`, `Scan`, `Review`, `DemoNotice`. No props. The scan page shows the first three once the stored batch has been read, and only `Capture` when the batch is `locked` |
| `components/catalog/catalog.tsx`, `components/genres/genre-editor.tsx` | `Catalog`, `GenreEditor`. No props |
| `components/auth/sign-in.tsx` | `SignIn({ open, onClose, onDone })`, a `Dialog`. `onDone`: the owner is signed in and confirmed. Not called when the page belonged to another account or to the demo: it then starts anew |
| `components/auth/welcome.tsx` | `Welcome`: the page `/`, and what `app/(app)/layout.tsx` shows while the mode is `none` |
| `components/auth/account-button.tsx` | `AccountButton`. Looks like the links beside it with `menuItem` of `components/ui/menu-item.ts` |
| `components/ui/` | `Button`: when `onClick` returns a promise, it is disabled until that ends. `buttonClass(variant)` gives a link the same look. `Dialog({ open, onClose, title })`. `Notice({ tone, button, onClose })`. `ErrorNotice({ error, onAction, onClose })`. `Field({ label, hint, check, error })` around one input. `Icon` |
| `lib/messages.tsx` | `useMessages()`: `showError(error, onAction)` and `showInfo(text)` put one message at the top of the page. `onAction` is what **Try again** does |
| `lib/errors.ts` | `ApiError`, and `explain(error, { mode, batchKept, continues })` for its words |
| `lib/api.ts` | `api(path, { body })` posts. Paths are written in full: `/api/books`. A request stopped with `signal` throws the signal's reason, not an `ApiError` |
| `lib/session.tsx` | A store of the module, not a provider, so that `/`, every screen and `lib/api.ts` see the same one. Also `startDemo()` and `supabase`, which is null without its two variables. A stored session counts as owner at once, also without a connection. Signing in ends demo in this browser. A session that ends by itself leaves the mode `owner`, without a token, until the page is loaded again. `signIn(email, password, confirm)`. `signOut()` ends the session or the demo, here and in the other tabs; delete the drafts first, because the `SIGNED_OUT` event changes nothing. **Leave demo** is in `components/auth/account-button.tsx` |
| `lib/demo-catalog.ts` | The demo Catalog: one record in `demo_books`, with the Books and the receipts of every saved row. `saveDemoRows(rows, genres)`, `withDemoBooks(asked, sorted)` after each classify, and `demoCatalog(genres)`, the `CatalogSource`. Each change is one transaction |
| `lib/taxonomy.tsx` | `genres` is null until the list has been loaded. `reload()` returns the list shown now, or throws an `ApiError` |
| `lib/batch.ts` | `newBatch()`, `newRow(values)`. The actions `load`, `add`, `clear`, `genres`. Rows of an unfinished save are left alone when a genre is deleted; they are looked at again when the phase changes |
| `lib/batch-scan.ts` | The actions `scan/…`. `withReading(row, item)` and `withSorting(row, item)` give the row after an extract or classify result, with its highlights. `withReading` keeps text that is already in the row |
| `lib/batch-review.ts` | The actions `review/…`, and what the rows mean: `duplicates`, `notes`, `blockers`, `toSave`, `savedWords`. A typed title makes a row `ok`, also when it was `waiting` or `unreadable`. A decision is dropped after any action that ends the duplicate. `copies: 0` stands for anything that is not a number of copies |
| `components/review/ai.ts` | `sortBook` and `readCover`: the one place where **Re-sort** and **Retake** ask the AI. The demo Catalog is looked at in `classify` of `lib/scan.ts`, so for a scan too. A new photo without a readable book counts as a failed retake. The `request_id` of an unanswered request is kept until the page is loaded again, not in `job`, which belongs to the scan |
| `components/review/running.ts` | `runAlone`: one Re-sort, Retake, Save or Discard at a time. It goes on when the user opens another screen |
| `lib/use-batch.tsx` | Also `ready`. `dispatch` counts at once, so `dispatch(x); await stored()` stores `x`. `clear()` deletes `current`, and `clear({ all: true })` both batches, for signing out. A change made while the page closes is left in `localStorage` (`keepLast` in `lib/drafts.ts`), because IndexedDB does not finish in time. If the stored batch cannot be read, `broken` is true, nothing is written over it and `stored()` rejects. `locked`: another tab has the batch. `state` then shows what was stored, changes are ignored, and `clear({ all: true })` still works. `stored()` and `putPhoto()` throw an `ApiError` with plain words. Also `addPhotos`, `retakePhoto`, `removeCover`, `problems`, and `adding`: not null while chosen photos are still being added, so wait with **Scan** |
| `lib/batch-store.ts` | The class behind `lib/use-batch.tsx`, without React, for unit tests |
| `lib/images.ts` | `prepare(file)`: throws an `ApiError` whose `message` is the reason in plain words |
| `components/capture/camera.tsx` | `Camera({ title, single, onPhotos, onClose })`: the camera dialog, with **Upload** when `single` or without a camera. FE-5 can use it for **Retake**. `CoverPhoto({ coverId, alt })` beside it shows a stored photo |
| `lib/scan.ts` | `extract(job, [{ id, photo }], { onWait, signal })`, `classify(job, items, { onWait, signal })`. Also `stop`: a signal that ends only the waiting. A wait over 60 seconds, or over 3 minutes in total for one request, is thrown. `runScan` is the whole scan |
| `lib/save.ts` | `saveRows(rows: Row[])`. `isUnclear(error, before)`: the rows may have been saved, so they stay locked. After one unclear try, being signed out or `rate_limited` does not unlock them either |
| `lib/match.ts` | `bookMatch(text)`, the copy of the SQL function, and `bookKey(book)`: equal for the same book, null without a title |
| `lib/catalog-source.ts` | `list(filter, signal)`, so that a newer search can stop the older one |

For the browser tests, in `e2e/web/helpers.ts`:

- `testBoth(title, body)` runs a **(phone)** item at 1280 px and at 390 px.
- `photo` is a fixture: `test("…", async ({ page, photo }) => …)`. It can also make noise, a transparent PNG and a turned phone photo.
- `signIn`, `startDemo` and `seedBatch` leave the page empty. Open the screen afterwards with `page.goto`.
- `queueAi(request, …entries)` and `aiCalls(request)` steer and count the fake Gemini. An entry can also hold `retry_after_seconds`. Results of equal photos or equal text are cached for the owner, and a cached one is not a call.
- `failApi(page, url, code)` answers with an error envelope. A failed request always writes to the console, so an error from the real backend needs `allowConsole(page, /409/)`.
- `alerts(page)` instead of `getByRole("alert")`: Next has an invisible alert of its own.
- `expectAccessible(page)`, `expectNoSidewaysScroll(page)`.

## Setup

```bash
git fetch origin && git checkout -B work origin/prototype
git config user.name  "$(git log -1 --format=%an 15e7a1d)"
git config user.email "$(git log -1 --format=%ae 15e7a1d)"
(cd backend && python3.14 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt)
node --version   # must be 24
npm install -g pnpm@12
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium
```

- In stage 1 there is no root `package.json` yet: make it first, with `packageManager` and `engines` filled in.
- No Node 24: `npm install -g node@24`, which comes from the npm registry.
- No Python 3.14: `pip install uv && uv python install 3.14`, then `uv venv --python 3.14 --seed .venv`. Python is needed because the browser tests run against the real backend.
- In the cloud environment of stage 1, Node 24 was already in `/opt/node24/bin`, and Chromium in `/opt/pw-browsers/chromium`. There: `export PATH=/opt/node24/bin:$PATH CHROMIUM_PATH=/opt/pw-browsers/chromium`, and no `playwright install`.
- The browser download is blocked: use a Chromium that is already there, through the `CHROMIUM_PATH` setting of `e2e/playwright.config.ts`. If there is none, no browser test can pass: push to `feature/<your feature>` instead of `prototype` and say so. The stage 1 agent finds this out for everyone.
- Two runs on one machine need their own `E2E_PORT` and `WEB_PORT`. An agent and its tester share a folder, so only one of them runs Playwright at a time.

## Handing over to the tester

Give the tester the feature's part of the spec, this file, and the list of changed files. The tester:

1. Opens the feature at 390 px and 1280 px, takes a screenshot of every state, and **looks at it**: text cut off, things overlapping, sideways scrolling, colours outside the spec, a button that cannot be reached.
2. Writes the Playwright test for each checklist item, with the title the spec gives, and runs it.
3. Uses it as a hurried real user would: double tap on every button, Back and reload in the middle of each step, no connection, a slow reply, 1,000 characters and emoji in a title, keyboard only.
4. Checks that each test can fail: break the behaviour for a moment and see the test go red.
5. Reports each checklist item as pass or fail with its test name, then each finding with the steps to repeat it.

The implementation agent fixes the findings and hands over again, until nothing is open. It then ticks its own items in FRONTEND-SPEC. An item without a passing test stays open, and so do the **(live)** items.

Screenshots are not committed.

## Checks

From the root: `pnpm check` (types, lint, unit tests) and `pnpm e2e` (builds the site, then all browser and API tests). While building, run only your own files: `pnpm e2e --project=web e2e/web/<name>.spec.ts`.

If you changed anything under `backend/tests/`: also the backend checks of [WORKFLOW.md](WORKFLOW.md).

## Pushing

1. Commit your own files in small commits with plain messages.
2. `git fetch origin && git rebase origin/prototype`.
3. Run all checks on the rebased result.
4. `git push origin HEAD:prototype`. If it is refused because someone else pushed, go back to step 2. In that repeat, `pnpm check` and your own browser tests are enough, if the new commits touch only files owned by others. If they touch a shared file, run everything.

- Never force-push. Never push anything that fails a check. Never push to `main`. No pull requests.
- If this environment refuses a push to `prototype`, push to a branch named `feature/<your feature>` and say so in the last message.
- Commits carry the repository owner's name only: no co-author lines and no mention of an AI tool, in messages, code or branch names.
- Never commit a key. The repository is public. No real Gemini, Supabase or Google request is made.

## Last message of each agent

What was pushed (commit IDs), which checklist items are open and why, changes to shared files, bugs seen in other features or the backend, and the model each of the two roles ran on.

## Final check, by the coordinator

- [ ] On a fresh copy of `prototype`: `pnpm check`, `pnpm e2e` and all backend checks pass
- [ ] Every test named in FRONTEND-SPEC exists, and every item that is not **(live)** is ticked
- [ ] Each screen looked at once at 390 px and 1280 px, as one app: same buttons, same words, same spacing
- [ ] The changes read once across features: tokens, drafts of the two modes, requests sent twice, text shown as HTML
- [ ] No key in any commit, no name but the owner's, and no mention of an AI tool
- [ ] PARENT-SPEC says what is built, and what is left for live checks
