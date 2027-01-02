import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.errors import AppError
from app.middleware import RequestMiddleware
from app.routers import catalog, classify, extract, imports, save, taxonomy

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
# At INFO these log URLs, which hold search text.
for name in ("httpx", "httpx2", "httpcore", "google_genai"):
    logging.getLogger(name).setLevel(logging.WARNING)

app = FastAPI(title="Library LKKS API")
app.add_middleware(RequestMiddleware)
for module in (extract, classify, save, catalog, taxonomy, imports):
    app.include_router(module.router)


@app.exception_handler(AppError)
async def app_error(request: Request, error: AppError) -> JSONResponse:
    request.state.error_code = error.code
    return JSONResponse(error.envelope(request.state.request_id), error.status)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
    first = error.errors()[0]
    if first["type"] == "too_long" and first["loc"][-1] == "items":
        return await app_error(request, AppError("batch_full"))
    return await app_error(request, AppError("invalid_input", _reason(first)))


@app.exception_handler(HTTPException)
async def http_error(request: Request, error: HTTPException) -> JSONResponse:
    if error.status_code == 404:
        return await app_error(request, AppError("not_found"))
    # FastAPI gives 400 for a body it cannot parse; the contract says 422.
    status = 405 if error.status_code == 405 else None
    return await app_error(request, AppError("invalid_input", status=status))


def _reason(error: dict) -> str:
    """Names the field and the rule, never the value that was sent."""
    kind = error["type"]
    if kind.startswith("union_tag"):
        reason = "is not one of the allowed values"
    elif kind.startswith("uuid"):
        reason = "must be a UUID"
    else:
        reason = error["msg"].removeprefix("Value error, ")
    field = ".".join(str(part) for part in error["loc"] if part != "body") or "body"
    return f"{field[:100]}: {reason}".encode("utf-8", "replace").decode()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
