import { describe, expect, test } from "vitest";

import { type Action, ApiError, BUTTONS, CODES, explain, toApiError, waitingTime } from "@/lib/errors";

// Section 5 of docs/specs/PARENT-SPEC.md, and the two codes of the browser.
const CONTRACT: Record<string, Action | null> = {
  invalid_input: "fix_input",
  too_large: "fix_input",
  batch_full: "scan_this_batch",
  unauthenticated: "sign_in",
  not_found: "reload",
  duplicate: "choose_duplicate_action",
  genre_in_use: "choose_replacement",
  demo_limit_reached: "come_back_tomorrow",
  rate_limited: "wait",
  quota_exhausted: "try_later",
  not_configured: "check_setup",
  auth_rejected: "check_setup",
  ai_unavailable: "retry",
  timeout: "retry",
  database_unavailable: "retry",
  internal_error: "retry",
  invalid_model_reply: null,
  refused: null,
  offline: "retry",
  unreachable: "retry",
};

const NOON = new Date(2027, 0, 1, 12, 0, 0);

describe("every code is covered", () => {
  test("no code is missing and none is made up", () => {
    expect(Object.keys(CODES).sort()).toEqual(Object.keys(CONTRACT).sort());
  });

  test.each(Object.entries(CONTRACT))("%s", (code, action) => {
    const error = new ApiError(code, "", undefined, 120);
    if (action) expect(error.action).toBe(action);
    expect(BUTTONS).toHaveProperty(error.action);
    for (const mode of ["owner", "demo"] as const) {
      const words = explain(error, { mode, now: NOON });
      expect(words).toMatch(/^[A-Z].+\.$/);
      expect(words).not.toMatch(/\{|undefined|null/);
      expect(words).not.toContain(code);
    }
  });

  test("the buttons", () => {
    const shown = Object.entries(BUTTONS).filter(([, label]) => label);
    expect(Object.fromEntries(shown)).toEqual({ retry: "Try again", sign_in: "Sign in", reload: "Refresh" });
  });

  test("an unknown code and a mistake in the page still have words", () => {
    expect(explain(new ApiError("something_new"))).toBe("Something went wrong. Try again.");
    expect(explain(toApiError(new TypeError("x is not a function")))).toBe("Something went wrong. Try again.");
  });
});

describe("words that depend on the place", () => {
  test("the server's message is shown only for invalid_input", () => {
    expect(explain(new ApiError("invalid_input", "name: This name is already used"))).toBe(
      "name: This name is already used. Correct it and try again.",
    );
    expect(explain(new ApiError("internal_error", "secret detail"))).not.toContain("secret detail");
  });

  test("the batch is named only where there is one", () => {
    const error = new ApiError("database_unavailable");
    expect(explain(error)).toBe("The library could not be reached. Try again.");
    expect(explain(error, { batchKept: true })).toBe("The library could not be reached. Your batch is kept. Try again.");
  });

  test("owner and demo", () => {
    expect(explain(new ApiError("auth_rejected"))).toContain("Check the server's keys.");
    expect(explain(new ApiError("auth_rejected"), { mode: "demo" })).toBe("The demo is not available right now.");
    expect(explain(new ApiError("batch_full"))).toContain("30");
    expect(explain(new ApiError("batch_full"), { mode: "demo" })).toContain("5");
  });

  test("a valid account that is not the owner", () => {
    const error = new ApiError("unauthenticated", "", "sign_in", null, null, 403);
    expect(explain(error)).toContain("This account is not the owner.");
  });
});

test("rate_limited continues by itself only where it is counted down", () => {
  const error = new ApiError("rate_limited", "", "wait", 90);
  expect(explain(error, { now: NOON })).toBe("Too many requests at once. Try again in 2 minutes.");
  expect(explain(error, { continues: true })).toBe("Too many requests at once. This continues by itself.");
});

test("waiting time in words", () => {
  const words = (seconds: number, now = NOON) => waitingTime(seconds, now, "en-US").replace(/\s/g, " ");
  expect(words(1)).toBe("in 1 minute");
  expect(words(60)).toBe("in 1 minute");
  expect(words(61)).toBe("in 2 minutes");
  expect(words(3599)).toBe("in 60 minutes");
  expect(words(3600)).toBe("at 1:00 PM");
  expect(words(4 * 3600 + 1)).toBe("at 4:01 PM"); // never too early
  expect(words(12 * 3600)).toBe("tomorrow at 12:00 AM");
  expect(words(20 * 3600)).toBe("tomorrow at 8:00 AM");

  const quota = new ApiError("quota_exhausted", "", "try_later", 20 * 60);
  expect(explain(quota, { now: NOON })).toBe("Today's free AI limit is used up. Try again in 20 minutes.");
  const limit = new ApiError("demo_limit_reached", "", "come_back_tomorrow", 13 * 3600);
  expect(explain(limit, { now: NOON })).toMatch(/Come back tomorrow at \d/);
});
