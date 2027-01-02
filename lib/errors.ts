import type { Mode } from "@/lib/session";

export type Action =
  | "retry"
  | "wait"
  | "try_later"
  | "come_back_tomorrow"
  | "sign_in"
  | "reload"
  | "fix_input"
  | "scan_this_batch"
  | "choose_duplicate_action"
  | "choose_replacement"
  | "check_setup";

/** `code` is one of section 5 of the parent spec, or `offline` or `unreachable`. */
export class ApiError extends Error {
  readonly code: string;
  readonly action: Action;
  /** Seconds. Present for the 429 codes. */
  readonly retryAfter: number | null;
  /** `error.items`, such as the rows of a 409 `duplicate`. */
  readonly items: unknown[] | null;
  /** HTTP status, or null when there was no reply. */
  readonly status: number | null;

  constructor(
    code: string,
    message = "",
    action: Action = CODES[code]?.action ?? "retry",
    retryAfter: number | null = null,
    items: unknown[] | null = null,
    status: number | null = null,
  ) {
    super(message || code);
    this.name = "ApiError";
    this.code = code;
    this.action = action;
    this.retryAfter = retryAfter;
    this.items = items;
    this.status = status;
  }
}

/** Anything that was thrown, as an ApiError. A mistake in the page itself becomes `internal_error`. */
export const toApiError = (error: unknown) => (error instanceof ApiError ? error : new ApiError("internal_error"));

type Words = { action: Action; what: string; next: string };

/** What happened, and what to do. `{when}` is the waiting time. */
export const CODES: Record<string, Words> = {
  invalid_input: { action: "fix_input", what: "Something in the request is not valid.", next: "Correct it and try again." },
  too_large: { action: "fix_input", what: "That is too large to send.", next: "Use fewer or smaller photos." },
  batch_full: { action: "scan_this_batch", what: "This batch is full.", next: "Scan this batch first." },
  unauthenticated: { action: "sign_in", what: "You are signed out.", next: "Sign in to continue." },
  not_found: { action: "reload", what: "That item no longer exists.", next: "Refresh the list." },
  duplicate: {
    action: "choose_duplicate_action",
    what: "This book is already in the Catalog.",
    next: "Choose Add copy or Skip.",
  },
  genre_in_use: { action: "choose_replacement", what: "Books use this genre.", next: "Choose where to move them." },
  demo_limit_reached: {
    action: "come_back_tomorrow",
    what: "The demo limit for today is used up.",
    next: "Come back {when}, or type the books in and save them.",
  },
  rate_limited: { action: "wait", what: "Too many requests at once.", next: "Try again {when}." },
  quota_exhausted: { action: "try_later", what: "Today's free AI limit is used up.", next: "Try again {when}." },
  not_configured: { action: "check_setup", what: "The server is not set up.", next: "Check the server's keys." },
  auth_rejected: { action: "check_setup", what: "The AI refused the server's key.", next: "Check the server's keys." },
  ai_unavailable: { action: "retry", what: "The AI did not answer.", next: "Try again." },
  timeout: { action: "retry", what: "The answer took too long.", next: "Try again." },
  database_unavailable: { action: "retry", what: "The library could not be reached.", next: "Try again." },
  internal_error: { action: "retry", what: "Something went wrong.", next: "Try again." },
  // On one cover or book, not on the request.
  invalid_model_reply: { action: "fix_input", what: "This cover could not be read.", next: "Retake it or type it in." },
  refused: { action: "fix_input", what: "This cover could not be read.", next: "Retake it or type it in." },
  // Only in the browser.
  offline: { action: "retry", what: "There is no connection.", next: "Check the internet connection, then try again." },
  unreachable: { action: "retry", what: "The server could not be reached.", next: "Try again in a moment." },
};

/** The button of each action, or null when there is none. */
export const BUTTONS: Record<Action, string | null> = {
  retry: "Try again",
  sign_in: "Sign in",
  reload: "Refresh",
  wait: null,
  try_later: null,
  come_back_tomorrow: null,
  fix_input: null,
  scan_this_batch: null,
  choose_duplicate_action: null,
  choose_replacement: null,
  check_setup: null,
};

/**
 * The error in words. `batchKept`: on the scan page, where the batch is stored in the browser.
 * `continues`: a countdown is shown, and then it goes on by itself.
 */
export function explain(
  error: ApiError,
  {
    mode = "owner",
    batchKept = false,
    continues = false,
    now = new Date(),
  }: { mode?: Mode; batchKept?: boolean; continues?: boolean; now?: Date } = {},
): string {
  let { what, next } = CODES[error.code] ?? CODES.internal_error;
  if (error.code === "invalid_input" && error.message !== error.code) what = sentence(error.message);
  if (error.code === "batch_full") what = `A batch holds ${mode === "demo" ? 5 : 30} books.`;
  if (error.code === "unauthenticated" && error.status === 403) {
    what = "This account is not the owner.";
    next = "Sign in with the owner's account.";
  }
  if (error.action === "check_setup" && mode === "demo") {
    what = "The demo is not available right now.";
    next = "";
  }
  if (continues) next = "This continues by itself.";
  next = next.replace("{when}", error.retryAfter === null ? "later" : waitingTime(error.retryAfter, now));
  return [what, batchKept && "Your batch is kept.", next].filter(Boolean).join(" ");
}

/** "in 1 minute", "in 20 minutes", "at 4:00 PM" or "tomorrow at 1:00 AM". Never too early. */
export function waitingTime(seconds: number, now = new Date(), locale?: string): string {
  if (seconds < 3600) {
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    return minutes === 1 ? "in 1 minute" : `in ${minutes} minutes`;
  }
  // Rounded up to the next whole minute, because seconds are not shown.
  const then = new Date(Math.ceil((now.getTime() + seconds * 1000) / 60_000) * 60_000);
  const clock = then.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return then.toDateString() === now.toDateString() ? `at ${clock}` : `tomorrow at ${clock}`;
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
