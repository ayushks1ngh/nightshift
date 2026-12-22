import { request, requestJson } from "../http.js";
import type { Clock } from "../log.js";
import { HttpError, type RetryOptions } from "../net/retry.js";
import { byCodeUnit } from "../order.js";
import { GITHUB_API, nextPage } from "../roles/dispatcher.js";
import { repoName, type TargetConfig } from "../target/config.js";
import { chooseClosingPr, closingRefs, GRAPHQL_BATCH, type ClosingRefs, type MergedPr } from "./closing-pr.js";

/** How far back the miner looks by default. */
export const DEFAULT_SINCE_MONTHS = 12;
// A hard stop per listing, so a broken `Link` header can never loop forever.
const MAX_PAGES = 20;
/** With this many closed bugs looked at and a fixing PR for none, the miner warns: something hides the links. */
export const NO_FIX_WARN_AT = 20;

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
  /** Whether the night leaves this issue's case out, as earlier nights settled it; its fix is then free for another case (D63). */
  leftOut?: (issue: number) => boolean;
  fetch?: typeof fetch;
  /** Read-only use, for the rate limit; never logged. */
  token?: string;
  api?: string;
  now?: Clock;
  log?: (message: string) => void;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

/** Finds up to `limit` past bugs for a backtest night; `leftOut` as in `MineOptions`. */
export type Mine = (limit: number, leftOut?: MineOptions["leftOut"]) => Promise<BacktestCase[]>;

/** What reading one issue's fixing PR needs. */
export type ReadOptions = Omit<MineOptions, "since" | "limit" | "leftOut" | "now">;

/** The merged PR that fixed an issue, and where it was found. */
export interface FixingPr extends MergedPr {
  via: "graphql" | "timeline";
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

/** The fixing PR of `issue`; `ahead` are the issues likely asked for next, read in the same GraphQL query. */
type FindFix = (issue: number, ahead: readonly number[]) => Promise<FixingPr | string>;

interface RawFile {
  filename: string;
  status: string;
}

/** `bt-black-1234`: a backtest bug's id, apart from the live queue's `black-1234`. */
export const backtestBugId = (config: TargetConfig, issue: number) => `bt-${repoName(config.upstream)}-${issue}`;

/** Why a case is skipped when an earlier case, `issue`, has the same fix: the same hidden tests are no second proof (D63). */
export const sharedFix = (pr: number, issue: number) => `its fix, PR ${pr}, is already a case (issue ${issue})`;

/** The default `since`: `months` months before `now`. */
export function monthsBefore(now: Date, months: number): string {
  const since = new Date(now.getTime());
  since.setUTCMonth(since.getUTCMonth() - months);
  return since.toISOString();
}

/**
 * Finds past bugs to backtest on, read-only: upstream issues with the target's bug labels, closed
 * since `since`, newest first, each closed by a merged PR, and only when that PR adds or changes files
 * under the target's test folder and changes files under its source folder (a PR that only adds tests
 * is not a fix). With a token, the closing PRs come from GraphQL, `GRAPHQL_BATCH` issues per query; an
 * issue GraphQL gives no merged PR for, and every issue without a token, is read through its REST
 * timeline (D52). A bug whose fixing PR is already a case's is skipped (D63). Stops at `limit`. Warns when it finds a fixing PR for none of `NO_FIX_WARN_AT` or
 * more issues.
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
  const findFix = fixFinder(gh, config, options);
  const cases: BacktestCase[] = [];
  const caseOfFix = new Map<number, number>();
  let looked = 0;
  let fixed = 0;
  for (const [at, issue] of issues.entries()) {
    if (cases.length >= options.limit) {
      break;
    }
    looked++;
    const pr = await findFix(
      issue.number,
      issues.slice(at + 1).map((next) => next.number),
    );
    fixed += typeof pr === "string" ? 0 : 1;
    const holder = typeof pr === "string" ? undefined : caseOfFix.get(pr.number);
    let found: BacktestCase | string;
    if (typeof pr === "string") {
      found = pr;
    } else {
      found = holder === undefined ? await caseFor(gh, config, issue, pr) : sharedFix(pr.number, holder);
    }
    if (typeof found === "string") {
      options.log?.(`backtest: skipping upstream issue ${issue.number}: ${found}`);
    } else {
      cases.push(found);
      if (options.leftOut?.(issue.number) !== true) {
        caseOfFix.set(found.pr, issue.number);
      }
    }
  }
  options.log?.(`backtest: found ${cases.length} case(s) among ${issues.length} closed bug(s) since ${since.slice(0, 10)}`);
  if (looked >= NO_FIX_WARN_AT && fixed === 0) {
    options.log?.(`backtest: found no fixing pull request for any of ${looked} closed bugs; the token may hide cross-references`);
  }
  return cases;
}

/**
 * The merged PR that fixed upstream issue `issue`, found exactly as the miner finds it; for the
 * pre-flight check.
 */
export function findFixingPr(config: TargetConfig, issue: number, options: ReadOptions): Promise<FixingPr | string> {
  return fixFinder(reader(config.upstream, options), config, options)(issue, []);
}

/** Whether upstream PR `pr` still exists: false only on HTTP 404. Any other failure is thrown, since it says nothing about the PR. */
export async function upstreamPrExists(config: TargetConfig, pr: number, options: ReadOptions): Promise<boolean> {
  try {
    await reader(config.upstream, options).get<unknown>(`/pulls/${pr}`, `PR ${pr}`);
    return true;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      return false;
    }
    throw error;
  }
}

/** Finds fixing PRs through GraphQL when there is a token, and through the REST timeline otherwise or when GraphQL has none. */
function fixFinder(gh: Reader, config: TargetConfig, options: ReadOptions): FindFix {
  const known = new Map<number, ClosingRefs | undefined>();
  return async (issue, ahead) => {
    if (options.token && !known.has(issue)) {
      const batch = [issue, ...ahead.filter((n) => n !== issue && !known.has(n))].slice(0, GRAPHQL_BATCH);
      const read = await closingRefs(config.upstream, batch, { token: options.token, fetch: options.fetch, api: options.api, retry: options.retry, log: options.log });
      read.forEach((refs, n) => known.set(n, refs));
    }
    const refs = known.get(issue);
    if (refs !== undefined && refs.merged.length > 0) {
      return found(chooseClosingPr(refs.merged, refs.closer), "graphql");
    }
    const timeline = await gh.pages<TimelineEvent>(`/issues/${issue}/timeline?per_page=100`, `the timeline of issue ${issue}`);
    return found(await closingPr(gh, config.upstream, timeline), "timeline");
  };
}

const found = (pr: MergedPr | string, via: FixingPr["via"]): FixingPr | string => (typeof pr === "string" ? pr : { ...pr, via });

/** The case for one closed issue and its fixing PR, or why it cannot be one. */
async function caseFor(gh: Reader, config: TargetConfig, issue: RawIssue, pr: MergedPr): Promise<BacktestCase | string> {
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
 * The merged PR that closed the issue, from its REST timeline: among the merged PRs of the same
 * repository that reference it, the one whose merge commit closed it; or, when the close names no
 * commit, the only merged one.
 */
async function closingPr(gh: Reader, upstream: string, timeline: readonly TimelineEvent[]): Promise<MergedPr | string> {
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
  const merged: MergedPr[] = [];
  for (const number of [...numbers].sort((a, b) => a - b)) {
    const pull = await gh.get<RawPull>(`/pulls/${number}`, `PR ${number}`);
    if (pull.merged && pull.merge_commit_sha !== null) {
      merged.push({ number, mergeSha: pull.merge_commit_sha });
    }
  }
  const closedBy = timeline.filter((e) => e.event === "closed" && typeof e.commit_id === "string").at(-1)?.commit_id;
  return chooseClosingPr(merged, typeof closedBy === "string" ? { commit: closedBy } : undefined);
}

/** Read-only GitHub calls on one repository, with a time limit each. */
interface Reader {
  get<T>(path: string, what: string): Promise<T>;
  /** Every page of a list, following `Link: rel="next"`. */
  pages<T>(path: string, what: string): Promise<T[]>;
}

function reader(repo: string, options: ReadOptions): Reader {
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
