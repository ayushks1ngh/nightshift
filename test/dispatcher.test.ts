import { describe, expect, it } from "vitest";
import { fetchOpenBugs, nextPage, takeBugs } from "../src/roles/dispatcher.js";
import { getTarget } from "../src/target/config.js";
import { instantRetry } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const API = "https://api.example";

const issue = (number: number, createdAt: string, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  body: `body ${number}`,
  html_url: `https://github.com/psf/black/issues/${number}`,
  created_at: createdAt,
  ...extra,
});

interface Call {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
}

function fakeFetch(pages: Record<string, { body: unknown; link?: string; status?: number }>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, signal: init.signal ?? undefined });
    const page = pages[url];
    if (page === undefined) {
      throw new Error(`unexpected ${url}`);
    }
    return new Response(JSON.stringify(page.body), {
      status: page.status ?? 200,
      headers: page.link === undefined ? {} : { link: page.link },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const FIRST = `${API}/repos/psf/black/issues?state=open&labels=T%3A%20bug&per_page=100`;
const SECOND = `${API}/repos/psf/black/issues?page=2`;

describe("fetchOpenBugs", () => {
  it("reads every page, skips pull requests and orders newest first", async () => {
    const { fetch, calls } = fakeFetch({
      [FIRST]: {
        body: [issue(10, "2026-01-01T00:00:00Z"), issue(11, "2026-03-01T00:00:00Z", { pull_request: {} })],
        link: `<${SECOND}>; rel="next", <${SECOND}>; rel="last"`,
      },
      [SECOND]: {
        body: [issue(12, "2026-02-01T00:00:00Z", { body: null }), issue(13, "2026-02-01T00:00:00Z")],
        link: `<${FIRST}>; rel="first"`,
      },
    });
    const bugs = await fetchOpenBugs(BLACK, { fetch, api: API });
    expect(bugs.map((b) => b.id)).toEqual(["black-12", "black-13", "black-10"]);
    expect(bugs[0]).toEqual({
      id: "black-12",
      title: "Issue 12",
      body: "",
      url: "https://github.com/psf/black/issues/12",
      createdAt: "2026-02-01T00:00:00Z",
    });
    expect(calls.map((c) => c.url)).toEqual([FIRST, SECOND]);
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps when each issue last changed upstream", async () => {
    const { fetch } = fakeFetch({ [FIRST]: { body: [issue(10, "2026-01-01T00:00:00Z", { updated_at: "2026-12-21T08:00:00Z" })] } });
    const bugs = await fetchOpenBugs(BLACK, { fetch, api: API });
    expect(bugs[0]?.updatedAt).toBe("2026-12-21T08:00:00Z");
  });

  it("sends the token when there is one", async () => {
    const { fetch, calls } = fakeFetch({ [FIRST]: { body: [] } });
    await fetchOpenBugs(BLACK, { fetch, api: API, token: "t0k" });
    expect(calls[0]?.headers.authorization).toBe("Bearer t0k");
  });

  it("names the page on an HTTP error or a failed request", async () => {
    const { fetch } = fakeFetch({ [FIRST]: { body: {}, status: 403 } });
    await expect(fetchOpenBugs(BLACK, { fetch, api: API })).rejects.toThrow(
      "reading psf/black issues (page 1) failed: HTTP 403",
    );
    const broken = (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof globalThis.fetch;
    const retry = instantRetry();
    await expect(fetchOpenBugs(BLACK, { fetch: broken, api: API, retry })).rejects.toThrow(
      "reading psf/black issues (page 1) failed: socket hang up",
    );
    expect(retry.lines).toHaveLength(4);
  });

  it("tries a page again after a network blip, and goes on", async () => {
    const { fetch } = fakeFetch({ [FIRST]: { body: [issue(1, "2026-01-01T00:00:00Z")] } });
    let blips = 1;
    const flaky = (async (url: string, init: RequestInit) => {
      if (blips-- > 0) {
        throw new TypeError("fetch failed");
      }
      return fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    const retry = instantRetry();
    expect((await fetchOpenBugs(BLACK, { fetch: flaky, api: API, retry })).map((bug) => bug.id)).toEqual(["black-1"]);
    expect(retry.lines).toEqual([
      "reading psf/black issues (page 1): try 1 of 5 failed: reading psf/black issues (page 1) failed: fetch failed; trying again in 2 s",
    ]);
  });

  it("stops a Link header that never ends", async () => {
    const { fetch } = fakeFetch({ [FIRST]: { body: [], link: `<${FIRST}>; rel="next"` } });
    await expect(fetchOpenBugs(BLACK, { fetch, api: API })).rejects.toThrow("more than 20 pages");
  });
});

describe("nextPage and takeBugs", () => {
  it("reads the next link", () => {
    expect(nextPage(null)).toBeUndefined();
    expect(nextPage('<a>; rel="prev"')).toBeUndefined();
    expect(nextPage('<a>; rel="prev", <b>; rel="next"')).toBe("b");
  });

  it("reads the next link as GitHub and odd headers write it", () => {
    expect(nextPage("")).toBeUndefined();
    expect(nextPage('<https://x/?page=2>;rel="next"')).toBe("https://x/?page=2");
    expect(nextPage(' <b>  ;  rel="next"; title="t"')).toBe("b");
    expect(nextPage('<b>\t;\nrel="next"')).toBe("b");
    expect(nextPage('junk <b>; rel="next"')).toBe("b");
    expect(nextPage('<a>x<b>; rel="next"')).toBe("b");
    expect(nextPage('<a<b>; rel="next"')).toBe("a<b");
    expect(nextPage('<>; rel="next", <c>; rel="next"')).toBe("c");
    expect(nextPage('<b>; rel="prev"; rel="next"')).toBeUndefined();
    expect(nextPage('<b> rel="next"')).toBeUndefined();
    expect(nextPage('<b; rel="next"')).toBeUndefined();
    expect(nextPage('<b>; rel=next')).toBeUndefined();
  });

  it("stays fast on a hostile Link header", () => {
    const started = Date.now();
    expect(nextPage("<".repeat(200_000))).toBeUndefined();
    expect(nextPage(`${"<".repeat(200_000)}>`)).toBeUndefined();
    expect(nextPage("<a>".repeat(100_000))).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("keeps the first n bugs without the date", () => {
    const bugs = [1, 2, 3].map((n) => ({ id: `b-${n}`, title: "t", body: "x", url: "u", createdAt: "c" }));
    expect(takeBugs(bugs, 2)).toEqual([
      { id: "b-1", title: "t", body: "x", url: "u" },
      { id: "b-2", title: "t", body: "x", url: "u" },
    ]);
  });
});
