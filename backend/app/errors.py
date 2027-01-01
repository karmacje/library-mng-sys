import math
from typing import Any

# code: (HTTP status, action, message)
CODES: dict[str, tuple[int, str, str]] = {
    "invalid_input": (422, "fix_input", "Something in the request is not valid."),
    "too_large": (413, "fix_input", "That is too large to send."),
    "batch_full": (422, "scan_this_batch", "A batch holds 30 books (demo 5)."),
    "unauthenticated": (401, "sign_in", "Please sign in again."),
    "not_found": (404, "reload", "That item no longer exists."),
    "duplicate": (409, "choose_duplicate_action", "This book is already in the Catalog."),
    "genre_in_use": (
        409,
        "choose_replacement",
        "Books use this genre. Choose where to move them.",
    ),
    "demo_limit_reached": (429, "come_back_tomorrow", "The demo limit for today is used up."),
    "rate_limited": (429, "wait", "Too many requests. Resuming shortly."),
    "quota_exhausted": (429, "try_later", "Today's free AI limit is used up."),
    "not_configured": (503, "check_setup", "The AI is not set up."),
    "auth_rejected": (503, "check_setup", "The AI is not set up."),
    "ai_unavailable": (503, "retry", "The AI did not answer."),
    "timeout": (504, "retry", "The AI did not answer."),
    "database_unavailable": (503, "retry", "Could not save. Your batch is kept."),
    "internal_error": (500, "retry", "Something went wrong."),
}


class AppError(Exception):
    def __init__(
        self,
        code: str,
        message: str | None = None,
        retry_after: float | None = None,
        items: list[Any] | None = None,
        status: int | None = None,
    ) -> None:
        super().__init__(code)
        default_status, self.action, default_message = CODES[code]
        self.code = code
        self.status = status or default_status
        self.message = message or default_message
        # Every 429 tells the client when to come back.
        self.retry_after = math.ceil(retry_after or 60) if self.status == 429 else None
        self.items = items

    def envelope(self, request_id: str) -> dict[str, Any]:
        error: dict[str, Any] = {
            "code": self.code,
            "message": self.message,
            "action": self.action,
        }
        if self.retry_after is not None:
            error["retry_after_seconds"] = self.retry_after
        if self.items is not None:
            error["items"] = self.items
        return {"request_id": request_id, "error": error}
