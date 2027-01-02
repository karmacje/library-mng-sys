# Library LKKS

Catalogs books from photos of their covers. The AI reads and sorts up to 30 covers, the owner checks the result and saves it.

| Part | Where |
|---|---|
| Website (Next.js) | `app/`, `components/`, `lib/` |
| API (FastAPI) | `backend/` |
| Database (Supabase) | `supabase/migrations/` |
| Product and specs | [docs/PRD.md](docs/PRD.md), [docs/specs/](docs/specs/) |

## Run it on a Windows PC

Needs [Node 24](https://nodejs.org) and [Python 3.14](https://www.python.org/downloads/). Commands are for PowerShell.

1. Once, from the repository root:

   ```powershell
   npm install -g pnpm@12
   pnpm install
   ```

2. Once, from `backend/`:

   ```powershell
   py -3.14 -m venv .venv
   .venv\Scripts\python.exe -m pip install -r requirements-dev.txt
   Copy-Item .env.example .env
   ```

   Fill in `.env`, except `DEMO_IP_SALT`. Its keys are secret and stay on this PC.

3. Every time, from the root. Then open http://localhost:3000.

   ```powershell
   backend\.venv\Scripts\python.exe dev.py
   ```

   It fills in `.env.local` and any value that is still empty, checks Supabase and Gemini, and runs the API and the website. `--check` stops after the checks. The API prints one line per request: `ms=` is the time it took, `code=` the error.

If PowerShell refuses to run `npm` or `pnpm` because scripts are disabled, use `npm.cmd` and `pnpm.cmd`.

## Checks

From the root. None of them uses a key or the internet.

| Command | Does |
|---|---|
| `pnpm check` | Types, lint and unit tests |
| `pnpm e2e` | Builds the site, then tests it in a real browser against the real API with a fake AI. Once before the first run: `pnpm exec playwright install chromium` |
| `pnpm e2e --project=api` | Only the tests of the API over HTTP |

The checks of the API alone are in [backend/README.md](backend/README.md).

`CHROMIUM_PATH` uses a Chromium that is already installed. `E2E_PORT` (8123) and `WEB_PORT` (3100) change the ports of the test servers.
