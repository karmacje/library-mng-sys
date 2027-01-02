"""Runs the whole app on this PC with the real Supabase and Gemini.

backend\\.venv\\Scripts\\python.exe dev.py           set up, check, run both servers
backend\\.venv\\Scripts\\python.exe dev.py --check   set up and check only
"""

import re
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).parent
BACKEND = ROOT / "backend"


def fill(path: Path, values: dict[str, str]) -> None:
    """Writes only the values that are still empty. Never changes one that is there."""
    if not path.exists():
        shutil.copy(path.with_name(".env.example"), path)
    text = path.read_text("utf-8")
    for name, value in values.items():
        if not dotenv_values(path).get(name):
            line = f"{name}={value}"
            text, found = re.subn(rf"(?m)^{name}=.*$", lambda _, line=line: line, text)
            text = text if found else f"{text.rstrip()}\n{line}\n"
            print(f"  filled  {name} in {path.relative_to(ROOT)}")
    path.write_text(text, "utf-8")


def check(name: str, call, problem: str) -> bool:
    """`call` gives True when all is well. Never prints a key or a reply."""
    started = time.monotonic()
    try:
        ok = call()
    except (httpx.HTTPError, ValueError, KeyError) as error:
        ok, problem = False, f"{problem} ({type(error).__name__})"
    ms = (time.monotonic() - started) * 1000
    print(f"  {'ok     ' if ok else 'PROBLEM'} {name} ({ms:.0f} ms){'' if ok else ': ' + problem}")
    return ok


def main() -> int:
    print("Setup")
    fill(BACKEND / ".env", {"DEMO_IP_SALT": secrets.token_hex(32)})
    env = dotenv_values(BACKEND / ".env")
    names = ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY", "GEMINI_API_KEY")
    if missing := [name for name in names if not env.get(name)]:
        print(f"  PROBLEM fill in backend/.env: {', '.join(missing)}")
        return 1
    url, public, secret, gemini = (env[name] for name in names)
    if public.startswith("sb_secret_"):  # The next step would put it in the website.
        print("  PROBLEM SUPABASE_PUBLISHABLE_KEY holds a secret key")
        return 1
    fill(
        ROOT / ".env.local",
        {"NEXT_PUBLIC_SUPABASE_URL": url, "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": public},
    )

    print("Checks")
    web = httpx.Client(timeout=20)
    anon, admin = {"apikey": public}, {"apikey": secret}
    model = env.get("GEMINI_MODEL") or "gemini-3.5-flash-lite"
    google = f"https://generativelanguage.googleapis.com/v1beta/models/{model}"
    needed = [
        check(
            "Supabase tables",
            lambda: web.post(f"{url}/rest/v1/rpc/get_taxonomy", headers=anon).json()["genres"],
            "run the files in supabase/migrations/ in order",
        ),
        check(
            "Supabase secret key",
            lambda: web.get(f"{url}/rest/v1/ai_requests?limit=1", headers=admin).is_success,
            "check SUPABASE_SECRET_KEY",
        ),
        check(
            "Gemini key and model",
            lambda: web.get(google, headers={"x-goog-api-key": gemini}).is_success,
            "check GEMINI_API_KEY and GEMINI_MODEL",
        ),
    ]
    check(
        "Your account",
        lambda: web.get(f"{url}/auth/v1/admin/users", headers=admin).json()["users"],
        "no user yet: Supabase dashboard > Authentication > Users > Add user",
    )
    check(
        "Public sign-up is off",
        lambda: web.get(f"{url}/auth/v1/settings", headers=anon).json()["disable_signup"],
        "turn it off: Supabase dashboard > Authentication > Sign In / Providers",
    )
    if not all(needed):
        return 1
    if "--check" in sys.argv:
        return 0

    print("\nOpen http://localhost:3000. Stop with Ctrl+C.")
    print("The API prints one line per request: ms= is the time it took, code= the error.\n")
    api = [sys.executable, "-m", "uvicorn", "app.main:app", "--reload", "--reload-dir", "app"]
    # The default of 5 s can close a connection just as the site uses it again: a 500 now and then.
    api += ["--timeout-keep-alive", "120"]
    site = [shutil.which("node") or "node", "node_modules/next/dist/bin/next", "dev"]
    running = []
    try:
        running.append(subprocess.Popen(api, cwd=BACKEND))
        running.append(subprocess.Popen(site, cwd=ROOT))
        while all(process.poll() is None for process in running):
            time.sleep(1)
        print("One of the two servers stopped, so the other one is stopped too.")
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        for process in running:  # /T: both start a child that would keep the port.
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True)


if __name__ == "__main__":
    sys.exit(main())
