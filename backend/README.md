# Library LKKS backend

FastAPI, Python 3.14. Run in PowerShell from `backend/`.

```powershell
py -3.14 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
Copy-Item .env.example .env   # then fill in the values
.venv\Scripts\python.exe -m uvicorn app.main:app --reload
.venv\Scripts\python.exe -m pytest
.venv\Scripts\python.exe -m ruff check .
```

Keep tool config in `pytest.ini` and `ruff.toml`: a `pyproject.toml` here would make Vercel ignore `requirements.txt`.
