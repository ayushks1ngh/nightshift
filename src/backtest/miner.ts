import { request, requestJson } from "../http.js";
import type { Clock } from "../log.js";
import type { RetryOptions } from "../net/retry.js";
import { byCodeUnit } from "../order.js";
import { GITHUB_API, nextPage } from "../roles/dispatcher.js";
import { repoName, type TargetConfig } from "../target/config.js";

/** How far back the miner looks by default. */
export const DEFAULT_SINCE_MONTHS = 12;
// A hard stop per listing, so a broken `Link` header can never loop forever.
const MAX_PAGES = 20;

/** One past bug the maintainers fixed with a merged PR that changed both code and tests. */
export interface BacktestCase {
  issue: { number: number; title: string; body: string; url: string; closedAt: string };
  /** The upstream PR that closed it. */
  pr: number;
  /** The PR's merge commit, and its first parent: the code the bug is worked on. */
  mergeSha: string;
  baseSha: string;
  /** The maintainers' test files from the PR (added or changed, under the target's test folder). Hidden from the agent. */
  testFiles: string[];
}

export interface MineOptions {
  /** Only issues closed at or after this time (ISO); 12 months before `now` by default. */
  since?: string;
  /** Stop once this many cases are found. */
  limit: number;
  fetch?: typeof fetch;
  /** Read-only use, for the rate limit; never logged. */
  token?: string;
  api?: string;
  now?: Clock;
  log?: (message: string) => void;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  closed_at: string | null;
  pull_request?: unknown;
}

interface TimelineEvent {
  event: string;
  commit_id?: string | null;
  source?: { issue?: { number: number; pull_request?: { merged_at?: string | null }; repository?: { full_name?: string } } };
}

interface RawPull {
  number: number;
  merged: boolean;
  merge_commit_sha: string | null;
}

interface RawFile {
  filename: string;
  status: string;
}

/** `bt-black-1234`: a backtest bug's id, apart from the live queue's `black-1234`. */
export const backtestBugId = (config: TargetConfig, issue: number) => `bt-${repoName(config.upstream)}-${issue}`;

/** The default `since`: `months` months before `now`. */
export function monthsBefore(now: Date, months: number): string {
  const since = new Date(now.getTime());
  since.setUTCMonth(since.getUTCMonth() - months);
  return since.toISOString();
}

/**
 * Finds past bugs to backtest on, read-only: upstream issues with the target's bug labels, closed
 * since `since`, newest first, each closed by a merged PR found through the issue's timeline, and
 * only when that PR adds or changes files under the target's test folder and changes files under its
 * source folder (a PR that only adds tests is not a fix). Stops at `limit`.
 */
export async function mineBacktestBugs(config: TargetConfig, options: MineOptions): Promise<BacktestCase[]> {
  const gh = reader(config.upstream, options);
  const since = options.since ?? monthsBefore((options.now ?? (() => new Date()))(), DEFAULT_SINCE_MONTHS);
  const labels = encodeURIComponent(config.bugLabels.join(","));
  const issues = (
    await gh.pages<RawIssue>(`/issues?state=closed&labels=${labels}&since=${encodeURIComponent(since)}&per_page=100`, "closed issues")
  )
    .filter((issue) => issue.pull_request === undefined && issue.closed_at !== null && issue.closed_at >= since)
    .sort((a, b) => ((a.closed_at as string) < (b.closed_at as string) ? 1 : -1));
  const cases: BacktestCase[] = [];
  for (const issue of issues) {
    if (cases.length >= options.limit) {
      break;
    }
    const found = await caseFor(gh, config, issue);
    if (typeof found === "string") {
      options.log?.(`backtest: skipping upstream issue ${issue.number}: ${found}`);
    } else {
      cases.push(found);
    }
  }
  options.log?.(`backtest: found ${cases.length} case(s) among ${issues.length} closed bug(s) since ${since.slice(0, 10)}`);
  return cases;
}

/** The case for one closed issue, or why it cannot be one. */
async function caseFor(gh: Reader, config: TargetConfig, issue: RawIssue): Promise<BacktestCase | string> {
  const timeline = await gh.pages<TimelineEvent>(`/issues/${issue.number}/timeline?per_page=100`, `the timeline of issue ${issue.number}`);
  const pr = await closingPr(gh, config.upstream, timeline);
  if (typeof pr === "string") {
    return pr;
  }
  const files = await gh.pages<RawFile>(`/pulls/${pr.number}/files?per_page=100`, `the files of PR ${pr.number}`);
  const testFiles = files
    .filter((file) => file.status !== "removed" && file.filename.startsWith(`${config.testDir}/`))
    .map((file) => file.filename)
    .sort(byCodeUnit);
  if (testFiles.length === 0) {
    return `PR ${pr.number} adds or changes no file under ${config.testDir}/`;
  }
  // A PR that only adds tests did not fix the bug; an earlier change did (D41).
  if (!files.some((file) => file.filename.startsWith(`${config.sourceDir}/`))) {
    return `PR ${pr.number} changes no file under ${config.sourceDir}/, so it only changes tests and is not the fix`;
  }
  const merge = await gh.get<{ parents: { sha: string }[] }>(`/commits/${pr.mergeSha}`, `commit ${pr.mergeSha.slice(0, 12)}`);
  const base = merge.parents[0]?.sha;
  if (base === undefined) {
    return `merge commit ${pr.mergeSha.slice(0, 12)} has no parent`;
  }
  return {
    issue: { number: issue.number, title: issue.title, body: issue.body ?? "", url: issue.html_url, closedAt: issue.closed_at as string },
    pr: pr.number,
    mergeSha: pr.mergeSha,
    baseSha: base,
    testFiles,
  };
}

/**
 * The merged PR that closed the issue: among the merged PRs of the same repository that reference it,
 * the one whose merge commit closed it; or, when the close names no commit, the only merged one.
 */
async function closingPr(gh: Reader, upstream: string, timeline: readonly TimelineEvent[]): Promise<{ number: number; mergeSha: string } | string> {
  const numbers = new Set<number>();
  for (const event of timeline) {
    const source = event.source?.issue;
    const sameRepo = source?.repository?.full_name?.toLowerCase() === upstream.toLowerCase();
    if (event.event === "cross-referenced" && source?.pull_request?.merged_at && sameRepo) {
      numbers.add(source.number);
    }
  }
  if (numbers.size === 0) {
    return "no merged pull request of the project references it";
  }
  const merged: { number: number; mergeSha: string }[] = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const pull = await gh.get<RawPull>(`/pulls/${number}`, `PR ${number}`);
    if (pull.merged && pull.merge_commit_sha !== null) {
      merged.push({ number, mergeSha: pull.merge_commit_sha });
    }
  }
  const closedBy = timeline.filter((e) => e.event === "closed" && typeof e.commit_id === "string").at(-1)?.commit_id;
  const byCommit = merged.find((pull) => pull.mergeSha === closedBy);
  if (byCommit !== undefined) {
    return byCommit;
  }
  if (merged.length === 1 && closedBy === undefined) {
    return merged[0] as { number: number; mergeSha: string };
  }
  return merged.length === 0 ? "the referencing pull requests were not merged" : "no single merged pull request closed it";
}

/** Read-only GitHub calls on one repository, with a time limit each. */
interface Reader {
  get<T>(path: string, what: string): Promise<T>;
  /** Every page of a list, following `Link: rel="next"`. */
  pages<T>(path: string, what: string): Promise<T[]>;
}

function reader(repo: string, options: MineOptions): Reader {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "hindsight-night-crew",
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
  };
  const url = (path: string) => `${options.api ?? GITHUB_API}/repos/${repo}${path}`;
  return {
    get: <T>(path: string, what: string) =>
      requestJson<T>(url(path), { headers }, `GitHub: reading ${what} of ${repo}`, { fetch: options.fetch, retry: options.retry }),
    pages: async <T>(path: string, what: string) => {
      const items: T[] = [];
      let next: string | undefined = url(path);
      for (let page = 1; next !== undefined; page++) {
        const where = `GitHub: reading ${what} of ${repo} (page ${page})`;
        if (page > MAX_PAGES) {
          throw new Error(`${where}: more than ${MAX_PAGES} pages`);
        }
        const read: { items: T[]; next: string | undefined } = await request(
          next,
          { headers },
          where,
          async (response) => ({ items: (await response.json()) as T[], next: nextPage(response.headers.get("link")) }),
          { fetch: options.fetch, retry: options.retry },
        );
        items.push(...read.items);
        next = read.next;
      }
      return items;
    },
  };
}
