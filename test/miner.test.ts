import { describe, expect, it } from "vitest";
import { backtestBugId, mineBacktestBugs, monthsBefore } from "../src/backtest/miner.js";
import { getTarget } from "../src/target/config.js";
import { instantRetry } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const API = "https://api.example";
const REPO = `${API}/repos/psf/black`;
const SINCE = "2026-01-01T00:00:00.000Z";
const ISSUES = `${REPO}/issues?state=closed&labels=T%3A%20bug&since=${encodeURIComponent(SINCE)}&per_page=100`;
const sha = (n: number) => String(n).repeat(40).slice(0, 40);

type Page = { body: unknown; link?: string; status?: number };

function fakeFetch(pages: Record<string, Page>) {
  const calls: { url: string; headers: Record<string, string>; signal?: AbortSignal | null }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, signal: init.signal });
    const page = pages[url];
    if (page === undefined) {
      throw new Error(`unexpected ${url}`);
    }
    return new Response(JSON.stringify(page.body), { status: page.status ?? 200, headers: page.link === undefined ? {} : { link: page.link } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

const issue = (number: number, closedAt: string | null, extra: Record<string, unknown> = {}) => ({
  number,
  title: `Issue ${number}`,
  body: `body ${number}`,
  html_url: `https://github.com/psf/black/issues/${number}`,
  closed_at: closedAt,
  ...extra,
});

const ref = (number: number, merged: boolean, repo = "psf/black") => ({
  event: "cross-referenced",
  source: { issue: { number, pull_request: { merged_at: merged ? "2026-06-01T00:00:00Z" : null }, repository: { full_name: repo } } },
});
const closed = (commit: string | null) => ({ event: "closed", commit_id: commit });
const pull = (number: number, merged = true) => ({ body: { number, merged, merge_commit_sha: merged ? sha(number) : null } });
const files = (...names: string[]) => ({ body: names.map((filename) => ({ filename, status: filename.includes("gone") ? "removed" : "modified" })) });
const commit = (number: number, parent: string | undefined) => ({ body: { parents: parent === undefined ? [] : [{ sha: parent }] } });

/** Every closed bug the miner meets, newest first, and why each is kept or skipped. */
function history(): Record<string, Page> {
  return {
    [ISSUES]: {
      body: [
        issue(10, "2026-06-10T00:00:00Z"),
        issue(11, "2026-06-11T00:00:00Z", { pull_request: {} }),
        issue(12, "2026-06-12T00:00:00Z", { body: null }),
        issue(13, "2026-06-13T00:00:00Z"),
        issue(14, "2025-06-01T00:00:00Z"),
        issue(15, "2026-06-15T00:00:00Z"),
      ],
      link: `<${REPO}/issues?page=2>; rel="next"`,
    },
    [`${REPO}/issues?page=2`]: { body: [issue(16, "2026-06-16T00:00:00Z"), issue(17, null), issue(18, "2026-06-18T00:00:00Z")] },
    // 10: closed by PR 20's merge commit; a test module changed.
    [`${REPO}/issues/10/timeline?per_page=100`]: { body: [ref(19, false), ref(20, true), closed(sha(20))] },
    [`${REPO}/pulls/20`]: pull(20),
    [`${REPO}/pulls/20/files?per_page=100`]: files("src/black/linegen.py", "tests/test_format.py", "tests/data/cases/x.py"),
    [`${REPO}/commits/${sha(20)}`]: commit(20, sha(1)),
    // 12: only a merged PR of another repository, and an unmerged one here.
    [`${REPO}/issues/12/timeline?per_page=100`]: { body: [ref(30, true, "someone/fork"), ref(31, false), closed(null)] },
    // 13: a merged PR that changed no test.
    [`${REPO}/issues/13/timeline?per_page=100`]: { body: [ref(21, true), closed(sha(21))] },
    [`${REPO}/pulls/21`]: pull(21),
    [`${REPO}/pulls/21/files?per_page=100`]: files("src/black/a.py", "docs/x.md"),
    // 15: two merged PRs and a close that names no commit.
    [`${REPO}/issues/15/timeline?per_page=100`]: { body: [ref(22, true), ref(23, true), closed(null)] },
    [`${REPO}/pulls/22`]: pull(22),
    [`${REPO}/pulls/23`]: pull(23),
    // 16: one merged PR, the close names no commit; the files span two pages, one test file removed.
    [`${REPO}/issues/16/timeline?per_page=100`]: { body: [ref(24, true), closed(null)] },
    [`${REPO}/pulls/24`]: pull(24),
    [`${REPO}/pulls/24/files?per_page=100`]: { ...files("tests/test_gone.py", "tests/test_b.py"), link: `<${REPO}/pulls/24/files?page=2>; rel="next"` },
    [`${REPO}/pulls/24/files?page=2`]: files("tests/test_a.py", "src/black/gone.py"),
    [`${REPO}/commits/${sha(24)}`]: commit(24, sha(2)),
    // 18: the referencing PR says merged in the timeline but is not.
    [`${REPO}/issues/18/timeline?per_page=100`]: { body: [ref(25, true), closed(null)] },
    [`${REPO}/pulls/25`]: pull(25, false),
  };
}

describe("mineBacktestBugs", () => {
  it("survives the blip that ended a real backtest: the first request fails, then GitHub answers", async () => {
    const { fetch } = fakeFetch(history());
    let first = true;
    const flaky = (async (url: string, init: RequestInit) => {
      if (first) {
        first = false;
        throw new TypeError("fetch failed");
      }
      return fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    const retry = instantRetry();
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch: flaky, api: API, retry });
    expect(cases.map((kase) => kase.issue.number)).toEqual([16, 10]);
    expect(retry.lines).toEqual([
      "GitHub: reading closed issues of psf/black (page 1): try 1 of 5 failed: GitHub: reading closed issues of psf/black (page 1) failed: fetch failed; trying again in 2 s",
    ]);
  });

  it("keeps bugs closed by one merged PR that changed code and tests, newest first, and says why it skips the rest", async () => {
    const { fetch, calls } = fakeFetch(history());
    const logs: string[] = [];
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch, api: API, token: "t0k", log: (m) => logs.push(m) });
    expect(cases).toEqual([
      {
        issue: { number: 16, title: "Issue 16", body: "body 16", url: "https://github.com/psf/black/issues/16", closedAt: "2026-06-16T00:00:00Z" },
        pr: 24,
        mergeSha: sha(24),
        baseSha: sha(2),
        testFiles: ["tests/test_a.py", "tests/test_b.py"],
      },
      {
        issue: { number: 10, title: "Issue 10", body: "body 10", url: "https://github.com/psf/black/issues/10", closedAt: "2026-06-10T00:00:00Z" },
        pr: 20,
        mergeSha: sha(20),
        baseSha: sha(1),
        testFiles: ["tests/data/cases/x.py", "tests/test_format.py"],
      },
    ]);
    expect(logs).toEqual([
      "backtest: skipping upstream issue 18: the referencing pull requests were not merged",
      "backtest: skipping upstream issue 15: no single merged pull request closed it",
      "backtest: skipping upstream issue 13: PR 21 adds or changes no file under tests/",
      "backtest: skipping upstream issue 12: no merged pull request of the project references it",
      "backtest: found 2 case(s) among 6 closed bug(s) since 2026-01-01",
    ]);
    expect(calls.every((c) => c.headers.authorization === "Bearer t0k" && c.signal instanceof AbortSignal)).toBe(true);
    expect(calls.some((c) => c.url.includes("/pulls/19"))).toBe(false);
  });

  it("stops at the limit and reads nothing more", async () => {
    const { fetch, calls } = fakeFetch(history());
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch, api: API });
    expect(cases.map((c) => c.issue.number)).toEqual([16]);
    expect(calls.some((c) => c.url.includes("/issues/18/"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/issues/10/"))).toBe(false);
    expect(calls[0]?.headers.authorization).toBeUndefined();
  });

  it("looks back 12 months by default", async () => {
    const since = "2025-12-21T00:00:00.000Z";
    const url = `${REPO}/issues?state=closed&labels=T%3A%20bug&since=${encodeURIComponent(since)}&per_page=100`;
    const { fetch } = fakeFetch({ [url]: { body: [] } });
    expect(await mineBacktestBugs(BLACK, { limit: 5, fetch, api: API, now: () => new Date("2026-12-21T00:00:00.000Z") })).toEqual([]);
    expect(monthsBefore(new Date("2026-03-31T00:00:00.000Z"), 1)).toBe("2026-03-03T00:00:00.000Z");
  });

  it("reports HTTP errors, network errors and endless pages", async () => {
    await expect(mineBacktestBugs(BLACK, { since: SINCE, limit: 1, api: API, fetch: fakeFetch({ [ISSUES]: { body: {}, status: 403 } }).fetch })).rejects.toThrow(
      "GitHub: reading closed issues of psf/black (page 1) failed: HTTP 403",
    );
    const broken = (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof globalThis.fetch;
    const retry = instantRetry();
    await expect(mineBacktestBugs(BLACK, { since: SINCE, limit: 1, api: API, fetch: broken, retry })).rejects.toThrow("(page 1) failed: socket hang up");
    expect(retry.waits).toHaveLength(4);
    const loop = fakeFetch({ [ISSUES]: { body: [], link: `<${ISSUES}>; rel="next"` } });
    await expect(mineBacktestBugs(BLACK, { since: SINCE, limit: 1, api: API, fetch: loop.fetch })).rejects.toThrow("more than 20 pages");
  });

  it("skips a merge commit without a parent", async () => {
    const pages = history();
    pages[`${REPO}/commits/${sha(24)}`] = commit(24, undefined);
    const logs: string[] = [];
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch: fakeFetch(pages).fetch, api: API, log: (m) => logs.push(m) });
    expect(cases.map((c) => c.issue.number)).toEqual([10]);
    expect(logs[1]).toBe(`backtest: skipping upstream issue 16: merge commit ${sha(24).slice(0, 12)} has no parent`);
  });

  it("lists test files in code-unit order, not locale order", async () => {
    const pages = history();
    pages[`${REPO}/pulls/24/files?page=2`] = files("tests/test_a.py", "tests/Test_Z.py", "src/black/x.py");
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch: fakeFetch(pages).fetch, api: API });
    expect(cases[0]?.testFiles).toEqual(["tests/Test_Z.py", "tests/test_a.py", "tests/test_b.py"]);
  });

  it("skips a PR that only changes tests: the bug was fixed earlier, so it is not the fix", async () => {
    const pages = history();
    pages[`${REPO}/pulls/24/files?page=2`] = files("tests/test_a.py", "docs/change_log.md", "srcx/a.py");
    const logs: string[] = [];
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch: fakeFetch(pages).fetch, api: API, log: (m) => logs.push(m) });
    expect(cases.map((c) => c.issue.number)).toEqual([10]);
    expect(logs[1]).toBe("backtest: skipping upstream issue 16: PR 24 changes no file under src/, so it only changes tests and is not the fix");
  });

  it("names backtest bugs apart from live ones", () => {
    expect(backtestBugId(BLACK, 4321)).toBe("bt-black-4321");
  });
});
