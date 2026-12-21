import { request } from "../http.js";
import type { BugInput } from "../ledger/index.js";
import type { RetryOptions } from "../net/retry.js";
import type { TargetConfig } from "../target/config.js";

export const GITHUB_API = "https://api.github.com";
const PER_PAGE = 100;
// A hard stop, so a broken `Link` header can never loop forever.
const MAX_PAGES = 20;

export interface FetchBugsOptions {
  /** A GitHub token for a higher rate limit. Read-only use; never logged. */
  token?: string;
  fetch?: typeof fetch;
  api?: string;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

interface Issue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  created_at: string;
  updated_at?: string;
  pull_request?: unknown;
}

/** A bug read from upstream, with when it was reported. */
export interface OpenBug extends BugInput {
  createdAt: string;
  /** When the issue last changed upstream (a comment, an edit, a label): new information since a triage. */
  updatedAt?: string;
}

/** The URL of the next page from a GitHub `Link` header, if there is one. */
export function nextPage(link: string | null): string | undefined {
  if (link === null) {
    return undefined;
  }
  for (const part of link.split(",")) {
    const url = nextUrl(part);
    if (url !== undefined) {
      return url;
    }
  }
  return undefined;
}

/**
 * The first non-empty `<url>` in one `Link` entry that is followed by `; rel="next"` (spaces allowed
 * around the `;`). Plain scanning, so a hostile header costs linear time.
 */
function nextUrl(part: string): string | undefined {
  let open = part.indexOf("<");
  while (open !== -1) {
    const close = part.indexOf(">", open + 1);
    if (close === -1) {
      return undefined;
    }
    if (close > open + 1 && isNextRel(part.slice(close + 1))) {
      return part.slice(open + 1, close);
    }
    // Any `<` before `close` ends at the same `>`, and so fails the same way.
    open = part.indexOf("<", close + 1);
  }
  return undefined;
}

function isNextRel(rest: string): boolean {
  const params = rest.trimStart();
  return params.startsWith(";") && params.slice(1).trimStart().startsWith('rel="next"');
}

/**
 * Reads the upstream project's open issues with the target's bug labels, all pages, read-only.
 * Pull requests are skipped. Newest first.
 */
export async function fetchOpenBugs(config: TargetConfig, options: FetchBugsOptions = {}): Promise<OpenBug[]> {
  const labels = encodeURIComponent(config.bugLabels.join(","));
  let url: string | undefined =
    `${options.api ?? GITHUB_API}/repos/${config.upstream}/issues?state=open&labels=${labels}&per_page=${PER_PAGE}`;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "hindsight-night-crew",
  };
  if (options.token !== undefined && options.token !== "") {
    headers.authorization = `Bearer ${options.token}`;
  }
  const issues: Issue[] = [];
  for (let page = 1; url !== undefined; page++) {
    if (page > MAX_PAGES) {
      throw new Error(`reading ${config.upstream} issues: more than ${MAX_PAGES} pages`);
    }
    const read: { items: Issue[]; next: string | undefined } = await request(
      url,
      { headers },
      `reading ${config.upstream} issues (page ${page})`,
      async (response) => ({ items: (await response.json()) as Issue[], next: nextPage(response.headers.get("link")) }),
      { fetch: options.fetch, retry: options.retry },
    );
    issues.push(...read.items);
    url = read.next;
  }
  return issues
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) => ({
      id: `${repoPrefix(config)}-${issue.number}`,
      title: issue.title,
      body: issue.body ?? "",
      url: issue.html_url,
      createdAt: issue.created_at,
      ...(issue.updated_at === undefined ? {} : { updatedAt: issue.updated_at }),
    }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

function repoPrefix(config: TargetConfig): string {
  return config.upstream.split("/")[1] ?? config.upstream;
}

/** The first `limit` bugs of the queue. */
export function takeBugs(bugs: readonly OpenBug[], limit: number): BugInput[] {
  return bugs.slice(0, limit).map(({ id, title, body, url }) => ({ id, title, body, url }));
}
