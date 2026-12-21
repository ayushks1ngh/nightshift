import { REQUEST_MS, requestJson, requestText } from "../http.js";
import { HttpError, withRetry, type RetryOptions } from "../net/retry.js";
import { assertNoUpstreamMention } from "./mentions.js";

export const GITHUB_API = "https://api.github.com";

/** Our fork on GitHub, and the token that may write to it. The token is never logged. */
export interface GitHub {
  /** `owner/repo` of the fork. */
  repo: string;
  token: string;
  fetch?: typeof fetch;
  api?: string;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

export interface PullRequest {
  number: number;
  headSha: string;
  url: string;
}

export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  headSha: string;
  startedAt: string;
}

export interface Job {
  id: number;
  name: string;
  conclusion: string | null;
}

function call<T>(gh: GitHub, method: string, path: string, what: string, body?: unknown): Promise<T> {
  return requestJson<T>(
    `${gh.api ?? GITHUB_API}/repos/${gh.repo}${path}`,
    {
      method,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "hindsight-night-crew",
        authorization: `Bearer ${gh.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    `GitHub: ${what}`,
    { fetch: gh.fetch, retry: gh.retry },
  );
}

interface RawPull {
  number: number;
  head: { sha: string };
  html_url: string;
}

const toPull = (raw: RawPull): PullRequest => ({ number: raw.number, headSha: raw.head.sha, url: raw.html_url });

/** The open PR from `branch` on the fork, if there is one. */
export async function findOpenPr(gh: GitHub, branch: string): Promise<PullRequest | undefined> {
  const owner = gh.repo.split("/")[0] as string;
  const head = encodeURIComponent(`${owner}:${branch}`);
  const pulls = await call<RawPull[]>(gh, "GET", `/pulls?state=open&head=${head}`, `looking up the open PR for ${branch}`);
  const first = pulls[0];
  return first === undefined ? undefined : toPull(first);
}

export interface PullState {
  state: "open" | "closed";
  merged: boolean;
}

/** Whether fork PR `prNumber` is open, closed or merged. Read-only. */
export async function pullState(gh: GitHub, prNumber: number): Promise<PullState> {
  const raw = await call<{ state: string; merged?: boolean; merged_at?: string | null }>(gh, "GET", `/pulls/${prNumber}`, `reading PR ${prNumber}'s state`);
  const merged = raw.merged === true || (raw.merged_at !== undefined && raw.merged_at !== null);
  return { state: raw.state === "open" ? "open" : "closed", merged };
}

export interface NewPullRequest {
  title: string;
  body: string;
  head: string;
  base: string;
}

/** Opens a PR on the fork. The title and body are checked for upstream mentions first. */
export async function createPr(gh: GitHub, pr: NewPullRequest): Promise<PullRequest> {
  assertNoUpstreamMention(pr.title, "a PR title");
  assertNoUpstreamMention(pr.body, "a PR body");
  assertNoUpstreamMention(pr.head, "a branch name");
  const raw = await call<RawPull>(gh, "POST", "/pulls", `opening a PR for ${pr.head}`, pr);
  return toPull(raw);
}

/** The PR's comments, oldest first (first page of 100). */
export async function prComments(gh: GitHub, prNumber: number): Promise<string[]> {
  const comments = await call<{ body: string }[]>(gh, "GET", `/issues/${prNumber}/comments?per_page=100`, `reading PR ${prNumber}'s comments`);
  return comments.map((comment) => comment.body);
}

/** Posts a comment on a fork PR. The text is checked for upstream mentions first. */
export async function createComment(gh: GitHub, prNumber: number, body: string): Promise<void> {
  assertNoUpstreamMention(body, "a PR comment");
  await call(gh, "POST", `/issues/${prNumber}/comments`, `commenting on PR ${prNumber}`, { body });
}

interface RawRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  run_started_at?: string;
  created_at: string;
}

/** The workflow runs for one commit, newest first. */
export async function workflowRuns(gh: GitHub, headSha: string): Promise<WorkflowRun[]> {
  const raw = await call<{ workflow_runs: RawRun[] }>(
    gh,
    "GET",
    `/actions/runs?head_sha=${headSha}&per_page=100`,
    `listing the workflow runs for ${headSha.slice(0, 12)}`,
  );
  return raw.workflow_runs
    .map((run) => ({
      id: run.id,
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      headSha: run.head_sha,
      startedAt: run.run_started_at ?? run.created_at,
    }))
    .sort((a, b) => b.id - a.id);
}

/** The jobs of one workflow run. */
export async function runJobs(gh: GitHub, runId: number): Promise<Job[]> {
  const raw = await call<{ jobs: Job[] }>(gh, "GET", `/actions/runs/${runId}/jobs?per_page=100`, `listing the jobs of run ${runId}`);
  return raw.jobs.map((job) => ({ id: job.id, name: job.name, conclusion: job.conclusion }));
}

/**
 * One job's log as text. GitHub answers with a redirect to a short-lived download URL on another
 * host; that redirect is followed by hand, without the token.
 */
export async function jobLog(gh: GitHub, jobId: number): Promise<string> {
  const what = `GitHub: reading the log of job ${jobId}`;
  const get = gh.fetch ?? fetch;
  const answer = await withRetry(
    what,
    async (): Promise<{ location: string } | { text: string }> => {
      let response: Response;
      try {
        response = await get(`${gh.api ?? GITHUB_API}/repos/${gh.repo}/actions/jobs/${jobId}/logs`, {
          redirect: "manual",
          headers: {
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "hindsight-night-crew",
            authorization: `Bearer ${gh.token}`,
          },
          signal: AbortSignal.timeout(REQUEST_MS),
        });
      } catch (error) {
        throw new Error(`${what} failed: ${(error as Error).message}`, { cause: error });
      }
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location !== null) {
        return { location };
      }
      if (!response.ok) {
        throw new HttpError(`${what} failed: HTTP ${response.status}`, response.status, response.headers);
      }
      return { text: await response.text() };
    },
    gh.retry,
  );
  if ("text" in answer) {
    return answer.text;
  }
  return requestText(answer.location, {}, what, { fetch: gh.fetch, timeoutMs: 60_000, retry: gh.retry });
}
