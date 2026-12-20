/** Every outside HTTP call has this time limit unless it sets its own. */
export const REQUEST_MS = 20_000;

export interface HttpOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Sends one request and returns the response text. Throws a clear error, naming `what` and the HTTP
 * status, on a network failure, a time-out or a non-2xx answer. Never puts headers (tokens) in the
 * error.
 */
export async function requestText(url: string, init: RequestInit, what: string, options: HttpOptions = {}): Promise<string> {
  const get = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await get(url, { ...init, signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_MS) });
  } catch (error) {
    throw new Error(`${what} failed: ${(error as Error).message}`, { cause: error });
  }
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${what} failed: HTTP ${response.status}${text === "" ? "" : `: ${text.slice(0, 300)}`}`);
  }
  return text;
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
