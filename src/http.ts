import { HttpError, withRetry, type RetryOptions } from "./net/retry.js";

/** Every outside HTTP call has this time limit unless it sets its own. */
export const REQUEST_MS = 20_000;

export interface HttpOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

// Only these are sent again after a failure; a write is retried by its caller, which looks first (D42).
const SAFE_METHODS = new Set(["GET", "HEAD"]);

/**
 * Sends one request and returns what `read` makes of the response. Throws a clear error, naming
 * `what` and the HTTP status (an `HttpError`), on a network failure, a time-out or a non-2xx answer.
 * A GET or HEAD is tried again after a transient failure (`withRetry`); other methods are tried once.
 * Never puts headers (tokens) in the error.
 */
export async function request<T>(
  url: string,
  init: RequestInit,
  what: string,
  read: (response: Response) => Promise<T>,
  options: HttpOptions = {},
): Promise<T> {
  const get = options.fetch ?? fetch;
  const safe = SAFE_METHODS.has((init.method ?? "GET").toUpperCase());
  const once = async (): Promise<T> => {
    let response: Response;
    try {
      response = await get(url, { ...init, signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_MS) });
    } catch (error) {
      throw new Error(`${what} failed: ${(error as Error).message}`, { cause: error });
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new HttpError(`${what} failed: HTTP ${response.status}${text === "" ? "" : `: ${text.slice(0, 300)}`}`, response.status, response.headers);
    }
    try {
      return await read(response);
    } catch (error) {
      throw new Error(`${what} failed: ${(error as Error).message}`, { cause: error });
    }
  };
  return withRetry(what, once, { ...options.retry, ...(safe ? {} : { tries: 1 }) });
}

/** `request`, read as text. */
export function requestText(url: string, init: RequestInit, what: string, options: HttpOptions = {}): Promise<string> {
  return request(url, init, what, (response) => response.text(), options);
}

/** `requestText`, parsed as JSON. */
export async function requestJson<T>(url: string, init: RequestInit, what: string, options: HttpOptions = {}): Promise<T> {
  const text = await requestText(url, init, what, options);
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new Error(`${what} failed: the answer is not JSON: ${(error as Error).message}`, { cause: error });
  }
}
