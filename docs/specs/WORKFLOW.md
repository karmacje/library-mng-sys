# Build workflow: parallel feature agents

One implementation agent per backend feature, all running at once. Each one builds its feature, hands it to a tester, fixes what the tester finds, and pushes to `prototype` by itself.

| Role | Model | Does |
|---|---|---|
| Implementation agent | Opus 5.6, high effort | Builds one feature with its unit tests, fixes findings, pushes |
| Tester (its sub-agent) | Sonnet 5.6, medium effort | Runs the checklist, writes and runs the Playwright test, tries to break the feature as a real user would. Does not edit `app/` |

Specs: [PARENT-SPEC.md](PARENT-SPEC.md) (contract), [BACKEND-SPEC.md](BACKEND-SPEC.md) (how). This file wins over BACKEND-SPEC on file names, ownership and interfaces.

## What is already built

BE-1 and the shared part of BE-3: all tables and access rules, `my_library`, `get_taxonomy`, `find_books`, `book_json`, `book_match`, errors, middleware, `Db`, `get_caller`, `require_owner`, the test setup, and the Playwright setup in `e2e/`, which now runs from the repository root. Read those files before writing anything.

## Who owns which files

Edit only your own files. If a shared file really needs a change, make it as small as possible, in its own commit, and push it at once.

| Feature | Owns | Migration | Tests in `backend/tests/` |
|---|---|---|---|
| BE-2 | `auth.py` | none | `test_auth.py` |
| BE-4 | `routers/extract.py`, `ai/gemini.py`, `ai/pipeline.py`, `ai/extract_prompt.py` | none | `test_extract.py`, `test_pipeline.py`, `test_gemini.py` |
| BE-5 | `routers/classify.py`, `ai/classify_prompt.py` | none | `test_classify.py` |
| BE-6 | `routers/save.py` | `20270101000200_save.sql` | `test_save.py` |
| BE-7 | `routers/catalog.py` | `20270101000300_books.sql` | `test_catalog.py` |
| BE-8 | `routers/taxonomy.py` | `20270101000400_taxonomy.sql` | `test_taxonomy.py` |
| BE-9 | `demo.py` | `20270101000500_demo.sql` | `test_demo.py` |
| BE-10 | `store.py` | `20270101000600_ai_requests.sql` | `test_requests.py`, `test_cache.py` |

- Each feature also owns `e2e/<router or module name>.spec.ts`.
- Pydantic models go in the feature's router. `schemas.py` holds only the shared types.
- Everyone else: `main.py`, `middleware.py`, `errors.py`, `db.py`, `schemas.py`, `conftest.py`, `pg.py`, `fakes.py`, `e2e_server.py` and the first migration are shared.

## Agreed interfaces

Build against these from the start, even while the other side is still a stub.

- Both AI routers: validate, then `store.once(..., work)`. Inside `work`, build the inputs and call `store.with_cache(..., run=...)`. Inside `run`, call `pipeline.run`. Put `request.state.usage = usage` for the log line.
- `pipeline.run(items, call, parse) -> (rows, usage)`. `items` is a list of objects with an `id`. `call(items)` returns a `ModelReply` for that list. `parse(row)` turns one raw model row (a dict) into the item result without `id`, or raises `ValueError`. `rows` maps each ID to its result, or to `{"error": "<code>"}`. BE-4 pushes this file first.
- `ai/gemini.py`: `generate(contents, *, schema, system, max_tokens, images) -> ModelReply`, through the `get_generate` dependency. `contents` is a list of strings and image `Part`s.
- Classify sends one JSON string as `contents[0]`, with the books under `"items"`. Its schema lists the allowed IDs as the `enum` of `subgenre_id`.
- `demo.claim(db, settings, request, endpoint)` raises or returns nothing. `demo.visitor_hash(request, settings)` gives the demo caller's name. `store.once` calls both.

## Database functions that write

`security definer`, `set search_path = ''`, qualified names, and this start:

```sql
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;
```

After each function: `revoke all on function … from public, anon, authenticated, service_role;`, then grant only what BACKEND-SPEC lists. `test_db_schema.py` checks all of this by itself.

## Setup

```bash
git fetch origin && git checkout -B work origin/prototype
git config user.name  "$(git log -1 --format=%an 15e7a1d)"
git config user.email "$(git log -1 --format=%ae 15e7a1d)"
cd backend && python3.14 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
cd .. && npm install -g pnpm@12 && pnpm install --frozen-lockfile
```

- No Python 3.14: `pip install uv && uv python install 3.14`, then `uv venv --python 3.14 --seed .venv`.
- The test database starts by itself, also as root. If it cannot, point `TEST_DATABASE_URL` at a local PostgreSQL superuser.
- Playwright needs no browser for the `api` project: its tests use the `request` client against the real server. It still builds the site first, which takes a few seconds.

## Checks

From `backend/`: `.venv/bin/python -m pytest -q`, `.venv/bin/python -m ruff check .`, `.venv/bin/python -m ruff format --check .`. From the root: `pnpm e2e --project=api`.

## Pushing

1. Commit your own files in small commits with plain messages.
2. `git fetch origin && git rebase origin/prototype`.
3. Run all checks on the rebased result.
4. `git push origin HEAD:prototype`. If it is refused because someone else pushed, go back to step 2.

- Never force-push. Never push anything that fails a check. Never push to `main`. No pull requests.
- If this environment refuses a push to `prototype`, push to a branch named `feature/<your feature>` and say so in the last message.
- Commits carry the repository owner's name only: no co-author lines and no mention of an AI tool, in messages, code or branch names.
- Never commit a key. The repository is public. No real Gemini or Supabase call is made.
