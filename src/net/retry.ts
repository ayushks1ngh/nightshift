import { setTimeout as delay } from "node:timers/promises";
import { log as stdoutLog, type Clock } from "../log.js";

/** Tries per outside call, the first included. */
export const TRIES = 5;
/** The wait before the second try; each later wait doubles, with jitter. */
export const FIRST_WAIT_MS = 2_000;
/** The longest backoff wait. */
export const MAX_BACKOFF_MS = 60_000;
/** The longest wait a server's `retry-after` or `x-ratelimit-reset` can ask for. */
export const MAX_WAIT_MS = 15 * 60_000;

export interface RetryOptions {
  /** Tries in all, the first included; `TRIES` by default. */
  tries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: Clock;
  /** A number in [0, 1) for the jitter; `Math.random` by default. */
  random?: () => number;
  /** Where each retry's line goes; the `onRetry` listeners (or stdout, when there are none) by default. */
  log?: (line: string) => void;
  /** Which errors to retry; by default `isTransient`, and never one an inner retry already gave up on. */
  transient?: (error: unknown) => boolean;
  /** The wait before try `attempt + 1`; backoff with jitter, or what the server asked for, by default. */
  waitMs?: (attempt: number, error: unknown) => number;
}

/** An HTTP answer that was not 2xx, with what the server said about waiting. Never holds request headers. */
export class HttpError extends Error {
  readonly retryAfter?: string;
  readonly rateLimitRemaining?: string;
  readonly rateLimitReset?: string;

  constructor(
    message: string,
    readonly status: number,
    headers?: Headers,
  ) {
    super(message);
    this.name = "HttpError";
    const header = (name: string) => headers?.get(name) ?? undefined;
    this.retryAfter = header("retry-after");
    this.rateLimitRemaining = header("x-ratelimit-remaining");
    this.rateLimitReset = header("x-ratelimit-reset");
  }
}

const TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
// Network failures as Node's fetch and git word them. Only errors of outside calls are matched against it.
const NETWORK_TEXT =
  /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|ENOTFOUND|socket hang up|timed out|timeout|could not resolve host|failed to connect|connection (?:reset|refused|timed out)|early EOF|remote end hung up|RPC failed|unexpected disconnect|gnutls|SSL_(?:read|connect|ERROR)|empty reply from server|returned error: (?:429|50[0234])/i;
// A push the remote refused is an answer, not a blip: trying again cannot change it.
const REJECTED = /\[(?:remote )?rejected\]|non-fast-forward|stale info|\bfetch first\b/i;

/** The error and its `cause`s, outermost first. */
function chain(error: unknown): unknown[] {
  const out: unknown[] = [];
  for (let at = error; at !== undefined && at !== null && out.length < 6; at = (at as { cause?: unknown }).cause) {
    out.push(at);
  }
  return out;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Whether an outside call's error is worth another try: a network error or time-out, HTTP 429, 500,
 * 502, 503 or 504, or GitHub's secondary rate limit (a 403 with `retry-after` or no calls left).
 * Other 4xx answers and a rejected `git push` are not.
 */
export function isTransient(error: unknown): boolean {
  const http = chain(error).find((e): e is HttpError => e instanceof HttpError);
  if (http !== undefined) {
    return TRANSIENT_STATUS.has(http.status) || (http.status === 403 && (http.retryAfter !== undefined || http.rateLimitRemaining === "0"));
  }
  const text = chain(error).map(messageOf).join("\n");
  if (REJECTED.test(text)) {
    return false;
  }
  const network = chain(error).some((e) => {
    const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown };
    return (typeof code === "string" && NETWORK_CODES.has(code)) || name === "TimeoutError";
  });
  return network || NETWORK_TEXT.test(text);
}

/** How long the server asked us to wait, from `retry-after` or, with no calls left, `x-ratelimit-reset`. */
export function serverWaitMs(error: unknown, now: number): number | undefined {
  const http = chain(error).find((e): e is HttpError => e instanceof HttpError);
  if (http?.retryAfter !== undefined) {
    const seconds = Number(http.retryAfter);
    const at = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(http.retryAfter);
    if (Number.isFinite(at)) {
      return Math.max(0, at - now);
    }
  }
  if (http?.rateLimitRemaining === "0" && http.rateLimitReset !== undefined) {
    const reset = Number(http.rateLimitReset) * 1000;
    if (Number.isFinite(reset)) {
      // A second past the reset, so the next call lands after it.
      return Math.max(0, reset - now + 1000);
    }
  }
  return undefined;
}

/** The backoff before try `attempt + 1`: 2 s, then 4–8 s, 8–16 s, ..., never more than `MAX_BACKOFF_MS`. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  if (attempt <= 1) {
    return FIRST_WAIT_MS;
  }
  return Math.min(MAX_BACKOFF_MS, Math.round(FIRST_WAIT_MS * 2 ** (attempt - 1) * (1 + random())));
}

/** What a retry loop learned about an error it let go. */
export interface OutsideMark {
  transient: boolean;
  /** True when a retry loop with more than one try gave up on it; an outer loop leaves it alone. */
  exhausted: boolean;
}

const marks = new WeakMap<object, OutsideMark>();

/**
 * Whether `error` (or one of its causes) came out of an outside call run through `withRetry`, and if
 * so whether it was transient. Undefined for errors of our own code.
 */
export function outsideError(error: unknown): OutsideMark | undefined {
  for (const at of chain(error)) {
    const mark = typeof at === "object" && at !== null ? marks.get(at) : undefined;
    if (mark !== undefined) {
      return mark;
    }
  }
  return undefined;
}

type Listener = (line: string) => void;
const listeners = new Set<Listener>();

/** Sends every retry line to `listener` (the night's log) until the returned function is called. */
export function onRetry(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function report(line: string): void {
  if (listeners.size === 0) {
    stdoutLog(line);
  }
  for (const listener of listeners) {
    listener(line);
  }
}

const defaultTransient = (error: unknown) => outsideError(error)?.exhausted !== true && isTransient(error);

/**
 * Runs one outside call, and runs it again after a transient error, up to `tries` times in all, with
 * backoff and jitter, or as long as the server asked (at most `MAX_WAIT_MS`). Each retry logs one
 * line. The error it finally lets go is marked for `outsideError`. Run only calls that are safe to
 * repeat: a read, or a write that looks up what an earlier try did first.
 */
export async function withRetry<T>(what: string, call: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const tries = Math.max(1, options.tries ?? TRIES);
  const sleep = options.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  const now = options.now ?? (() => new Date());
  const retriable = options.transient ?? defaultTransient;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const transient = retriable(error);
      if (!transient || attempt >= tries) {
        if (typeof error === "object" && error !== null) {
          const inner = outsideError(error);
          const isTransientNow = transient || isTransient(error);
          marks.set(error, { transient: isTransientNow, exhausted: inner?.exhausted === true || (isTransientNow && tries > 1) });
        }
        throw error;
      }
      const server = serverWaitMs(error, now().getTime());
      const backoff = backoffMs(attempt, options.random);
      const waitMs = options.waitMs?.(attempt, error) ?? Math.min(MAX_WAIT_MS, Math.max(backoff, server ?? 0));
      const line = `${what}: try ${attempt} of ${tries} failed: ${messageOf(error).split("\n")[0]}; trying again in ${Math.round(waitMs / 1000)} s`;
      (options.log ?? report)(line);
      await sleep(waitMs);
    }
  }
}
