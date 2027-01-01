import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, apiFile } from "@/lib/api";
import { ApiError } from "@/lib/errors";

// An owner's session is always there. What counts is the mode.
const session = vi.hoisted(() => ({ getMode: vi.fn(), getToken: vi.fn(), refreshToken: vi.fn() }));
vi.mock("@/lib/session", () => session);

const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  session.getMode.mockReturnValue("owner");
  session.getToken.mockResolvedValue("old-token");
  session.refreshToken.mockResolvedValue("new-token");
});
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const envelope = (code: string, status: number, more = {}) =>
  json({ request_id: "r", error: { code, message: "Words.", action: "retry", ...more } }, status);
const sentToken = (call: number) => new Headers(fetch.mock.calls[call][1]?.headers).get("Authorization");
const failure = (promise: Promise<unknown>): Promise<ApiError> =>
  promise.then(
    () => expect.fail("it did not throw"),
    (error) => error,
  );

describe("sign-in header per mode", () => {
  test("owner sends the token", async () => {
    fetch.mockResolvedValue(json({ genres: [] }));
    expect(await api("/api/taxonomy")).toEqual({ genres: [] });
    expect(sentToken(0)).toBe("Bearer old-token");
  });

  test("demo sends none, even with an old session stored", async () => {
    session.getMode.mockReturnValue("demo");
    fetch.mockResolvedValue(json({}));
    await api("/api/extract", { body: { items: [] } });
    expect(new Headers(fetch.mock.calls[0][1]?.headers).has("Authorization")).toBe(false);
    expect(session.getToken).not.toHaveBeenCalled();
  });

  test("a demo 401 is not repeated with the old session", async () => {
    session.getMode.mockReturnValue("demo");
    fetch.mockResolvedValue(envelope("unauthenticated", 401));
    expect((await failure(api("/api/books"))).code).toBe("unauthenticated");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(session.refreshToken).not.toHaveBeenCalled();
  });
});

test.each(["owner", "none", "loading"])("owner never falls back to demo: %s without a token", async (mode) => {
  session.getMode.mockReturnValue(mode);
  session.getToken.mockResolvedValue(null);
  for (const call of [api("/api/taxonomy"), api("/api/extract", { body: {} }), apiFile("/api/books/export")]) {
    expect(await failure(call)).toMatchObject({ code: "unauthenticated", action: "sign_in" });
  }
  expect(fetch).not.toHaveBeenCalled();
});

describe("one refresh", () => {
  test("a 401 refreshes, and the same request is repeated", async () => {
    fetch.mockResolvedValueOnce(envelope("unauthenticated", 401)).mockResolvedValueOnce(json({ ok: true }));
    expect(await api("/api/books/save", { body: { items: [1] } })).toEqual({ ok: true });
    expect(session.refreshToken).toHaveBeenCalledTimes(1);
    expect([sentToken(0), sentToken(1)]).toEqual(["Bearer old-token", "Bearer new-token"]);
    expect(fetch.mock.calls[1][1]?.body).toBe(fetch.mock.calls[0][1]?.body);
  });

  test("a second 401 is thrown", async () => {
    fetch.mockImplementation(async () => envelope("unauthenticated", 401));
    expect((await failure(api("/api/books"))).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(session.refreshToken).toHaveBeenCalledTimes(1);
  });

  test("a session that cannot be renewed is not asked again", async () => {
    session.refreshToken.mockResolvedValue(null);
    fetch.mockResolvedValue(envelope("unauthenticated", 401));
    expect((await failure(api("/api/books"))).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test("a 403 is not refreshed", async () => {
    fetch.mockResolvedValue(envelope("unauthenticated", 403));
    expect((await failure(api("/api/taxonomy"))).status).toBe(403);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(session.refreshToken).not.toHaveBeenCalled();
  });
});

describe("replies without an envelope", () => {
  const html = (status: number) => new Response("<html>An error occurred</html>", { status });

  test.each([
    ["an HTML 502", () => html(502), "unreachable"],
    ["a plain 413", () => html(413), "too_large"],
    ["a 504", () => html(504), "timeout"],
    ["an empty 500", () => new Response(null, { status: 500 }), "unreachable"],
    ["JSON of something else", () => json({ error: "no" }, 500), "unreachable"],
    ["a 200 that is not JSON", () => html(200), "unreachable"],
  ])("%s", async (_, reply, code) => {
    fetch.mockImplementation(async () => reply());
    expect((await failure(api("/api/books"))).code).toBe(code);
  });

  test("no network, also in the middle of a reply", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await failure(api("/api/books"))).toMatchObject({ code: "offline", status: null });
    for (const status of [200, 503]) {
      const broken = new ReadableStream({ start: (controller) => controller.error(new TypeError("network error")) });
      fetch.mockResolvedValueOnce(new Response(broken, { status }));
      expect((await failure(api("/api/books"))).code).toBe("offline");
    }
  });
});

test("the envelope is read in full", async () => {
  const items = [{ receipt: "r1" }];
  fetch.mockResolvedValue(envelope("duplicate", 409, { action: "choose_duplicate_action", items }));
  expect(await failure(api("/api/books/save", { body: {} }))).toMatchObject({
    code: "duplicate",
    message: "Words.",
    action: "choose_duplicate_action",
    retryAfter: null,
    items,
    status: 409,
  });
  fetch.mockResolvedValue(envelope("rate_limited", 429, { action: "wait", retry_after_seconds: 7 }));
  expect((await failure(api("/api/books"))).retryAfter).toBe(7);
});

describe("time limits", () => {
  const limits = () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    fetch.mockImplementation(async () => json({}));
    return spy;
  };

  test("130 seconds for the AI, 30 for the rest", async () => {
    const spy = limits();
    for (const path of ["/api/extract", "/api/classify", "/api/books/save", "/api/books?q=extract"]) await api(path);
    expect(spy.mock.calls.flat()).toEqual([130_000, 130_000, 30_000, 30_000]);
  });

  test("our own limit is a timeout", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("", "TimeoutError")));
    fetch.mockImplementation(async (_, init) => {
      init!.signal!.throwIfAborted();
      return json({});
    });
    expect((await failure(api("/api/books"))).code).toBe("timeout");
  });

  test("a request that the caller stops is not an error of the API", async () => {
    const stop = new AbortController();
    fetch.mockImplementation(async (_, init) => {
      stop.abort();
      init!.signal!.throwIfAborted();
      return json({});
    });
    const reason = await failure(api("/api/books", { signal: stop.signal }));
    expect(reason).not.toBeInstanceOf(ApiError);
    expect(reason.name).toBe("AbortError");
  });
});

test("a deletion and a file", async () => {
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await api("/api/books/1", { method: "DELETE" })).toBeUndefined();
  expect(fetch.mock.calls[0][1]?.method).toBe("DELETE");
  fetch.mockResolvedValueOnce(new Response("title\r\n"));
  expect(await (await apiFile("/api/books/export")).text()).toBe("title\r\n");
  expect(sentToken(1)).toBe("Bearer old-token");
});
