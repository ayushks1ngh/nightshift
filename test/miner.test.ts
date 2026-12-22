import { describe, expect, it } from "vitest";
import { backtestBugId, findFixingPr, mineBacktestBugs, monthsBefore, NO_FIX_WARN_AT } from "../src/backtest/miner.js";
import { getTarget } from "../src/target/config.js";
import { instantRetry } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const API = "https://api.example";
const REPO = `${API}/repos/psf/black`;
const SINCE = "2026-01-01T00:00:00.000Z";
const ISSUES = `${REPO}/issues?state=closed&labels=T%3A%20bug&since=${encodeURIComponent(SINCE)}&per_page=100`;
const sha = (n: number) => String(n).repeat(40).slice(0, 40);

const GRAPHQL = `${API}/graphql`;

type Page = { body: unknown; link?: string; status?: number };
type GraphqlBody = { query: string; variables: Record<string, unknown> };

/** Answers REST reads from `pages`, and GraphQL queries from `graphql`. */
function fakeFetch(pages: Record<string, Page>, graphql?: (body: GraphqlBody) => Page) {
  const calls: { url: string; method: string; headers: Record<string, string>; signal?: AbortSignal | null; body?: GraphqlBody }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as GraphqlBody) : undefined;
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, signal: init.signal, body });
    const page = url === GRAPHQL && graphql !== undefined && body !== undefined ? graphql(body) : pages[url];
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

/** The issue numbers a GraphQL query asks for, in order. */
const asked = (query: string) => [...query.matchAll(/\bi(\d+): issue\(number: \1\)/g)].map((match) => Number(match[1]));
const graphqlCalls = (calls: { url: string; body?: GraphqlBody }[]) => calls.filter((c) => c.url === GRAPHQL).map((c) => c.body as GraphqlBody);

type Refs = { prs?: { number: number; merged?: boolean; repo?: string }[]; closer?: { __typename: string; oid?: string; number?: number } | null };

const rawRefs = (refs: Refs) => ({
  closedByPullRequestsReferences: {
    nodes: (refs.prs ?? []).map((pr) => ({
      number: pr.number,
      merged: pr.merged ?? true,
      mergeCommit: (pr.merged ?? true) ? { oid: sha(pr.number) } : null,
      repository: { nameWithOwner: pr.repo ?? "psf/black" },
    })),
  },
  timelineItems: { nodes: refs.closer === undefined ? [] : [{ closer: refs.closer }] },
});

/** A GraphQL endpoint that knows the closing PRs of `known` (null: no such issue) and none for every other issue. */
function graphqlAnswers(known: Record<number, Refs | null>, errors?: unknown[]): (body: GraphqlBody) => Page {
  return ({ query }) => {
    const repository = Object.fromEntries(asked(query).map((n) => [`i${n}`, known[n] === null ? null : rawRefs(known[n] ?? {})]));
    return { body: { data: { repository }, ...(errors === undefined ? {} : { errors }) } };
  };
}

/** `count` closed bugs, numbered from 100, none with a fixing PR anywhere. */
function unfixed(count: number): Record<string, Page> {
  const numbers = Array.from({ length: count }, (_, i) => 100 + i);
  const pages: Record<string, Page> = {
    [ISSUES]: { body: numbers.map((n) => issue(n, new Date(Date.UTC(2026, 5, 1) + n * 60_000).toISOString())) },
  };
  for (const n of numbers) {
    pages[`${REPO}/issues/${n}/timeline?per_page=100`] = { body: [closed(null)] };
  }
  return pages;
}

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
    // GraphQL knows no closing PR for any of them, so each is read through its timeline.
    const { fetch, calls } = fakeFetch(history(), graphqlAnswers({}));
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
    expect(graphqlCalls(calls).map((body) => asked(body.query))).toEqual([[18, 16, 15, 13, 12, 10]]);
  });

  it("finds the closing PRs through GraphQL, all issues in one query, choosing the PR the close names", async () => {
    const pages = history();
    pages[`${REPO}/pulls/23/files?per_page=100`] = files("src/black/b.py", "tests/test_c.py");
    pages[`${REPO}/commits/${sha(23)}`] = commit(23, sha(3));
    const { fetch, calls } = fakeFetch(
      pages,
      graphqlAnswers({
        10: { prs: [{ number: 20 }], closer: { __typename: "PullRequest", number: 20 } },
        12: { prs: [{ number: 30, repo: "someone/fork" }] },
        13: { prs: [{ number: 21 }], closer: { __typename: "Commit", oid: sha(21) } },
        15: { prs: [{ number: 23 }, { number: 22 }], closer: { __typename: "Commit", oid: sha(23) } },
        16: { prs: [{ number: 24 }], closer: null },
        18: { prs: [{ number: 25, merged: false }] },
      }),
    );
    const logs: string[] = [];
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch, api: API, token: "t0k", log: (m) => logs.push(m) });
    expect(cases.map((c) => [c.issue.number, c.pr, c.mergeSha, c.baseSha])).toEqual([
      [16, 24, sha(24), sha(2)],
      [15, 23, sha(23), sha(3)],
      [10, 20, sha(20), sha(1)],
    ]);
    expect(logs).toEqual([
      "backtest: skipping upstream issue 18: the referencing pull requests were not merged",
      "backtest: skipping upstream issue 13: PR 21 adds or changes no file under tests/",
      "backtest: skipping upstream issue 12: no merged pull request of the project references it",
      "backtest: found 3 case(s) among 6 closed bug(s) since 2026-01-01",
    ]);
    const [query] = graphqlCalls(calls);
    expect(graphqlCalls(calls)).toHaveLength(1);
    expect(query?.query).toMatch(/^query\(/);
    expect(query?.query).not.toContain("mutation");
    expect(query?.variables).toEqual({ owner: "psf", name: "black" });
    expect(calls.filter((c) => c.url === GRAPHQL).every((c) => c.method === "POST" && c.headers.authorization === "Bearer t0k")).toBe(true);
    // Only the issues GraphQL gave no merged PR of the project for are read through their timelines.
    expect(calls.filter((c) => c.url.includes("/timeline")).map((c) => c.url)).toEqual([
      `${REPO}/issues/18/timeline?per_page=100`,
      `${REPO}/issues/12/timeline?per_page=100`,
    ]);
    expect(calls.some((c) => c.url === `${REPO}/pulls/24` || c.url === `${REPO}/pulls/20`)).toBe(false);
  });

  it("stops on a GraphQL answer with errors and no data, and says what GitHub said", async () => {
    const retry = instantRetry();
    const forbidden = { body: { data: null, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }] } };
    const { fetch, calls } = fakeFetch(history(), () => forbidden);
    await expect(mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch, api: API, token: "t0k", retry })).rejects.toThrow(
      "GitHub GraphQL: reading the closing pull requests of 6 issue(s) of psf/black failed: Resource not accessible by personal access token",
    );
    expect(graphqlCalls(calls)).toHaveLength(1);
    expect(retry.lines).toEqual([]);
  });

  it("tries again when GraphQL says it is rate limited, with HTTP 200", async () => {
    const retry = instantRetry();
    const answers = graphqlAnswers({ 16: { prs: [{ number: 24 }] } });
    let first = true;
    const { fetch } = fakeFetch(history(), (body) => {
      if (first) {
        first = false;
        return { body: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }] } };
      }
      return answers(body);
    });
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch, api: API, token: "t0k", retry });
    expect(cases.map((c) => c.issue.number)).toEqual([16]);
    expect(retry.lines).toHaveLength(1);
    expect(retry.lines[0]).toContain("try 1 of 5 failed: GitHub GraphQL: reading the closing pull requests of 6 issue(s) of psf/black failed: API rate limit exceeded");
  });

  it("reads an issue GraphQL could not through its timeline, and logs GraphQL's errors once", async () => {
    const problem = { type: "NOT_FOUND", message: "Could not resolve to an Issue with the number of 10.", path: ["repository", "i10"] };
    const { fetch, calls } = fakeFetch(history(), graphqlAnswers({ 10: null, 16: { prs: [{ number: 24 }] } }, [problem, problem]));
    const logs: string[] = [];
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch, api: API, token: "t0k", log: (m) => logs.push(m) });
    expect(cases.map((c) => [c.issue.number, c.pr])).toEqual([
      [16, 24],
      [10, 20],
    ]);
    expect(logs[0]).toBe(
      "backtest: GraphQL answered with errors, so the issues it gave nothing for are read through their timelines: Could not resolve to an Issue with the number of 10. (and 1 more)",
    );
    expect(calls.some((c) => c.url === `${REPO}/issues/10/timeline?per_page=100`)).toBe(true);
    expect(calls.some((c) => c.url === `${REPO}/issues/16/timeline?per_page=100`)).toBe(false);
  });

  it("reads 50 issues per GraphQL query, and warns when not one closed bug has a fixing PR", async () => {
    const { fetch, calls } = fakeFetch(unfixed(55), graphqlAnswers({}));
    const logs: string[] = [];
    expect(await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch, api: API, token: "t0k", log: (m) => logs.push(m) })).toEqual([]);
    const batches = graphqlCalls(calls).map((body) => asked(body.query));
    expect(batches.map((batch) => batch.length)).toEqual([50, 5]);
    expect(batches[0]?.slice(0, 2)).toEqual([154, 153]);
    expect(batches[1]).toEqual([104, 103, 102, 101, 100]);
    expect(logs.slice(-2)).toEqual([
      "backtest: found 0 case(s) among 55 closed bug(s) since 2026-01-01",
      "backtest: found no fixing pull request for any of 55 closed bugs; the token may hide cross-references",
    ]);
  });

  it("does not warn below the threshold, or when a fixing PR was found", async () => {
    const few: string[] = [];
    await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch: fakeFetch(unfixed(NO_FIX_WARN_AT - 1)).fetch, api: API, log: (m) => few.push(m) });
    expect(few.at(-1)).toBe(`backtest: found 0 case(s) among ${NO_FIX_WARN_AT - 1} closed bug(s) since 2026-01-01`);

    // A fixing PR that changed no test is still a fixing PR: the links are not hidden.
    const pages = unfixed(NO_FIX_WARN_AT);
    pages[`${REPO}/pulls/21/files?per_page=100`] = files("src/black/a.py");
    const some: string[] = [];
    const answers = graphqlAnswers({ 100: { prs: [{ number: 21 }] } });
    await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch: fakeFetch(pages, answers).fetch, api: API, token: "t0k", log: (m) => some.push(m) });
    expect(some.at(-1)).toBe(`backtest: found 0 case(s) among ${NO_FIX_WARN_AT} closed bug(s) since 2026-01-01`);
  });

  it("queries GraphQL only for the issues it still needs", async () => {
    const pages = unfixed(55);
    pages[`${REPO}/pulls/20/files?per_page=100`] = files("src/black/a.py", "tests/test_a.py");
    pages[`${REPO}/commits/${sha(20)}`] = commit(20, sha(1));
    const { fetch, calls } = fakeFetch(pages, graphqlAnswers({ 154: { prs: [{ number: 20 }] } }));
    const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 1, fetch, api: API, token: "t0k" });
    expect(cases.map((c) => [c.issue.number, c.pr])).toEqual([[154, 20]]);
    expect(graphqlCalls(calls)).toHaveLength(1);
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

  describe("when one PR fixed two bugs", () => {
    // Issues 16 and 15 are both fixed by PR 24; 10 has its own fix.
    const shared = () => fakeFetch(history(), graphqlAnswers({ 16: { prs: [{ number: 24 }] }, 15: { prs: [{ number: 24 }] }, 10: { prs: [{ number: 20 }] } }));
    const SKIPPED = "backtest: skipping upstream issue 15: its fix, PR 24, is already a case (issue 16)";

    it("keeps the first bug only, says why, and does not count the other towards the limit", async () => {
      const { fetch, calls } = shared();
      const logs: string[] = [];
      const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 2, fetch, api: API, token: "t0k", log: (m) => logs.push(m) });
      expect(cases.map((c) => [c.issue.number, c.pr])).toEqual([
        [16, 24],
        [10, 20],
      ]);
      expect(logs).toContain(SKIPPED);
      expect(calls.filter((c) => c.url === `${REPO}/pulls/24/files?per_page=100`)).toHaveLength(1);
    });

    it("keeps the second when the night leaves the first out", async () => {
      const logs: string[] = [];
      const cases = await mineBacktestBugs(BLACK, { since: SINCE, limit: 10, fetch: shared().fetch, api: API, token: "t0k", leftOut: (n) => n === 16, log: (m) => logs.push(m) });
      expect(cases.map((c) => c.issue.number)).toEqual([16, 15, 10]);
      expect(logs).not.toContain(SKIPPED);
    });
  });

  it("finds one issue's fixing PR as the miner does, for the pre-flight check", async () => {
    const pages = history();
    const graphql = fakeFetch(pages, graphqlAnswers({ 10: { prs: [{ number: 20 }] } }));
    expect(await findFixingPr(BLACK, 10, { fetch: graphql.fetch, api: API, token: "t0k" })).toEqual({ number: 20, mergeSha: sha(20), via: "graphql" });
    expect(graphqlCalls(graphql.calls).map((body) => asked(body.query))).toEqual([[10]]);

    const fallback = fakeFetch(pages, graphqlAnswers({}));
    expect(await findFixingPr(BLACK, 10, { fetch: fallback.fetch, api: API, token: "t0k" })).toEqual({ number: 20, mergeSha: sha(20), via: "timeline" });

    const anonymous = fakeFetch(pages);
    expect(await findFixingPr(BLACK, 12, { fetch: anonymous.fetch, api: API })).toBe("no merged pull request of the project references it");
    expect(anonymous.calls.some((c) => c.url === GRAPHQL)).toBe(false);
  });

  it("names backtest bugs apart from live ones", () => {
    expect(backtestBugId(BLACK, 4321)).toBe("bt-black-4321");
  });
});
