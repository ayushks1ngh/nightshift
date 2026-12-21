import { afterEach, describe, expect, it } from "vitest";
import {
  backoffMs,
  HttpError,
  isTransient,
  MAX_BACKOFF_MS,
  MAX_WAIT_MS,
  onRetry,
  outsideError,
  serverWaitMs,
  withRetry,
} from "../src/net/retry.js";
import { instantRetry } from "./helpers.js";

const http = (status: number, headers: Record<string, string> = {}) => new HttpError(`HTTP ${status}`, status, new Headers(headers));
const coded = (code: string) => Object.assign(new Error(`connect ${code}`), { code });

describe("isTransient", () => {
  it("retries network errors and time-outs, also as a cause", () => {
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    expect(isTransient(new Error("wrapped", { cause: coded("ECONNRESET") }))).toBe(true);
    expect(isTransient(coded("EAI_AGAIN"))).toBe(true);
    expect(isTransient(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe(true);
    expect(isTransient(new Error("git fetch failed with exit 128: fatal: unable to access: Could not resolve host: github.com"))).toBe(true);
    expect(isTransient(new Error("git push timed out"))).toBe(true);
  });

  it("retries 429 and 5xx answers, and GitHub's secondary rate limit", () => {
    for (const status of [429, 500, 502, 503, 504]) {
      expect(isTransient(http(status))).toBe(true);
    }
    expect(isTransient(http(403, { "retry-after": "30" }))).toBe(true);
    expect(isTransient(http(403, { "x-ratelimit-remaining": "0" }))).toBe(true);
  });

  it("never retries other 4xx answers, a rejected push, or an error of our own", () => {
    for (const status of [400, 401, 403, 404, 410, 422, 501]) {
      expect(isTransient(http(status))).toBe(false);
    }
    expect(isTransient(new Error("git push failed with exit 1: ! [rejected] b -> b (non-fast-forward)"))).toBe(false);
    expect(isTransient(new Error("git push failed with exit 1: ! [remote rejected] b -> b (stale info); timed out"))).toBe(false);
    expect(isTransient(new Error("refusing to send a PR title"))).toBe(false);
    expect(isTransient("a string")).toBe(false);
    expect(isTransient(undefined)).toBe(false);
  });
});

describe("waits", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");

  it("reads retry-after in seconds or as a date, and the rate limit's reset", () => {
    expect(serverWaitMs(http(429, { "retry-after": "30" }), now)).toBe(30_000);
    expect(serverWaitMs(http(503, { "retry-after": "Mon, 21 Dec 2026 00:01:00 GMT" }), now)).toBe(60_000);
    expect(serverWaitMs(http(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 120) }), now)).toBe(121_000);
    expect(serverWaitMs(http(503, { "retry-after": "soon" }), now)).toBeUndefined();
    expect(serverWaitMs(http(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "x" }), now)).toBeUndefined();
    expect(serverWaitMs(new Error("x"), now)).toBeUndefined();
  });

  it("backs off 2 s, then doubles with jitter, up to a minute", () => {
    expect(backoffMs(1)).toBe(2_000);
    expect(backoffMs(2, () => 0)).toBe(4_000);
    expect(backoffMs(2, () => 0.999)).toBeLessThan(8_000);
    expect(backoffMs(3, () => 0.5)).toBe(12_000);
    expect(backoffMs(9, () => 0.5)).toBe(MAX_BACKOFF_MS);
  });
});

describe("withRetry", () => {
  const stops: (() => void)[] = [];
  afterEach(() => stops.splice(0).forEach((stop) => stop()));

  it("tries again after a transient error, logs one line per retry, and returns the answer", async () => {
    const retry = instantRetry();
    let calls = 0;
    const answer = await withRetry(
      "GitHub: x",
      async () => {
        calls++;
        if (calls < 3) {
          throw new TypeError("fetch failed");
        }
        return "ok";
      },
      retry,
    );
    expect(answer).toBe("ok");
    expect(retry.waits).toEqual([2_000, 4_000]);
    expect(retry.lines).toEqual([
      "GitHub: x: try 1 of 5 failed: fetch failed; trying again in 2 s",
      "GitHub: x: try 2 of 5 failed: fetch failed; trying again in 4 s",
    ]);
  });

  it("gives up after 5 tries and marks the error as an exhausted outside error", async () => {
    const retry = instantRetry();
    const error = http(503);
    await expect(withRetry("SonarQube: y", () => Promise.reject(error), retry)).rejects.toBe(error);
    expect(retry.waits).toHaveLength(4);
    expect(outsideError(error)).toEqual({ transient: true, exhausted: true });
    expect(outsideError(new Error("wrapper", { cause: error }))).toEqual({ transient: true, exhausted: true });
    // An outer loop leaves an error the inner loop gave up on alone.
    const outer = instantRetry();
    await expect(withRetry("outer", () => Promise.reject(error), outer)).rejects.toBe(error);
    expect(outer.waits).toEqual([]);
  });

  it("never retries a 4xx answer, and marks it as not transient", async () => {
    const retry = instantRetry();
    const error = http(404);
    await expect(withRetry("GitHub: z", () => Promise.reject(error), retry)).rejects.toBe(error);
    expect(retry.waits).toEqual([]);
    expect(outsideError(error)).toEqual({ transient: false, exhausted: false });
    expect(outsideError(new Error("ours"))).toBeUndefined();
  });

  it("waits as long as the server asks, but no more than 15 minutes", async () => {
    const now = () => new Date("2026-12-21T00:00:00Z");
    const answers = [http(429, { "retry-after": "90" }), http(403, { "retry-after": "86400" })];
    const retry = { ...instantRetry(), now };
    const answer = await withRetry(
      "GitHub: w",
      async () => {
        const next = answers.shift();
        if (next !== undefined) {
          throw next;
        }
        return 1;
      },
      retry,
    );
    expect(answer).toBe(1);
    expect(retry.waits).toEqual([90_000, MAX_WAIT_MS]);
  });

  it("takes its own tries, test and waits, and marks a non-object error not at all", async () => {
    const retry = { ...instantRetry(), tries: 2, transient: () => true, waitMs: () => 7 };
    await expect(withRetry("custom", () => Promise.reject("plain"), retry)).rejects.toBe("plain");
    expect(retry.waits).toEqual([7]);
  });

  it("sends retry lines to the night's listeners instead of stdout", async () => {
    const lines: string[] = [];
    stops.push(onRetry((line) => lines.push(line)));
    const sleep = async () => undefined;
    let calls = 0;
    await withRetry(
      "git: fetching o/r",
      async () => {
        if (calls++ === 0) {
          throw new Error("git fetch failed with exit 128: fatal: early EOF");
        }
      },
      { sleep },
    );
    expect(lines).toEqual(["git: fetching o/r: try 1 of 5 failed: git fetch failed with exit 128: fatal: early EOF; trying again in 2 s"]);
  });
});
