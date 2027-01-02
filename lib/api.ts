import { type Action, ApiError, CODES } from "@/lib/errors";
import { getMode, getToken, refreshToken } from "@/lib/session";

/** A `body` that is a Blob is sent as it is, anything else as JSON. */
type Options = { method?: string; body?: unknown; signal?: AbortSignal };

const AI_PATHS = ["/api/extract", "/api/classify"];

/** The only place that calls `/api`. Throws an ApiError, or the signal's own reason when the caller stops it. */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  return request(path, options, async (response) => {
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ApiError("unreachable", "", "retry", null, null, response.status);
    }
  });
}

/** A file, such as the CSV export: a plain link would carry no sign-in header. */
export async function apiFile(path: string): Promise<Blob> {
  return request(path, {}, (response) => response.blob());
}

async function request<T>(path: string, options: Options, read: (response: Response) => Promise<T>): Promise<T> {
  // Only demo may ask without a token. An owner's request without one would count as demo.
  if (getMode() === "demo") return send(path, options, null, read);
  const token = await getToken();
  if (!token) throw new ApiError("unauthenticated");
  try {
    return await send(path, options, token, read);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
    const renewed = await refreshToken();
    if (!renewed) throw error;
    return send(path, options, renewed, read);
  }
}

async function send<T>(
  path: string,
  { method, body, signal }: Options,
  token: string | null,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const limit = AbortSignal.timeout(AI_PATHS.includes(path) ? 130_000 : 30_000);
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const file = body instanceof Blob;
  if (body !== undefined) headers["Content-Type"] = file ? "application/octet-stream" : "application/json";
  try {
    const response = await fetch(path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body: body === undefined || file ? body : JSON.stringify(body),
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    if (!response.ok) throw await refusal(response);
    return await read(response);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (signal?.aborted) throw signal.reason;
    throw new ApiError(limit.aborted ? "timeout" : "offline");
  }
}

/** The error envelope of the backend, or the code for a reply that is not one. */
async function refusal(response: Response): Promise<ApiError> {
  const { status } = response;
  let error;
  try {
    error = JSON.parse(await response.text())?.error;
  } catch (reason) {
    if (!(reason instanceof SyntaxError)) throw reason; // The connection was lost while reading.
  }
  if (typeof error?.code === "string") {
    const { code, message, action, retry_after_seconds: retryAfter, items } = error;
    return new ApiError(code, message, action as Action, retryAfter ?? null, items ?? null, status);
  }
  const code = status === 413 ? "too_large" : status === 504 ? "timeout" : "unreachable";
  return new ApiError(code, "", CODES[code].action, null, null, status);
}
