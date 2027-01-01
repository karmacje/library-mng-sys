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
   Copy-Item .env.example .env.local
   ```

   Fill in `.env.local`. Without the two Supabase values only the demo works.

2. Once, from `backend/`:

   ```powershell
   py -3.14 -m venv .venv
   .venv\Scripts\python.exe -m pip install -r requirements-dev.txt
   Copy-Item .env.example .env
   ```

   Fill in `.env`. Its keys are secret and stay on this PC.

3. Every time, the API in one window, from `backend/`:

   ```powershell
   .venv\Scripts\python.exe -m uvicorn app.main:app --reload
   ```

4. And the website in another window, from the root. Then open http://localhost:3000.

   ```powershell
   pnpm dev
   ```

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
