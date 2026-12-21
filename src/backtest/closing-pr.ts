import { graphqlQuery, type GraphqlOptions } from "../github/graphql.js";

/** A merged PR of the project, with its merge commit. */
export interface MergedPr {
  number: number;
  mergeSha: string;
}

/** What the issue's last close names: the commit, or the PR, that closed it. */
export interface Closer {
  commit?: string;
  pr?: number;
}

/** Issues per GraphQL query. */
export const GRAPHQL_BATCH = 50;
// Closing PRs read per issue. More is rare, and then no single PR closed it anyway.
const CLOSING_PRS = 10;

/**
 * The PR that closed the issue, among its merged PRs of the same repository: the one the last close
 * names (by merge commit or by number); or, when the close names nothing, the only one.
 */
export function chooseClosingPr(merged: readonly MergedPr[], closer: Closer | undefined): MergedPr | string {
  const named = merged.find((pull) => (closer?.commit !== undefined && pull.mergeSha === closer.commit) || (closer?.pr !== undefined && pull.number === closer.pr));
  if (named !== undefined) {
    return named;
  }
  if (merged.length === 1 && closer === undefined) {
    return merged[0] as MergedPr;
  }
  return merged.length === 0 ? "the referencing pull requests were not merged" : "no single merged pull request closed it";
}

/** What GraphQL says closed one issue: its merged closing PRs of the same repository, and its last close. */
export interface ClosingRefs {
  merged: MergedPr[];
  closer?: Closer;
}

interface RawRefs {
  closedByPullRequestsReferences?: {
    nodes?: ({ number: number; merged: boolean; mergeCommit: { oid: string } | null; repository: { nameWithOwner: string } } | null)[];
  } | null;
  timelineItems?: { nodes?: ({ closer?: { __typename: string; oid?: string; number?: number } | null } | null)[] } | null;
}

const FRAGMENT = `fragment closing on Issue {
  closedByPullRequestsReferences(first: ${CLOSING_PRS}) { nodes { number merged mergeCommit { oid } repository { nameWithOwner } } }
  timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { closer { __typename ... on Commit { oid } ... on PullRequest { number } } } } }
}`;

/**
 * Reads the closing PRs of up to `GRAPHQL_BATCH` issues in one GraphQL query, one alias per issue.
 * Every number asked for is in the answer, undefined when GraphQL returned nothing for it (an
 * `errors` entry, logged once); such an issue is for the caller to read another way.
 */
export async function closingRefs(
  upstream: string,
  numbers: readonly number[],
  options: GraphqlOptions & { log?: (message: string) => void },
): Promise<Map<number, ClosingRefs | undefined>> {
  if (numbers.length === 0 || numbers.length > GRAPHQL_BATCH || !numbers.every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error(`GitHub GraphQL: expected 1 to ${GRAPHQL_BATCH} issue numbers, got ${numbers.join(", ") || "none"}`);
  }
  const [owner, name] = upstream.split("/");
  const aliases = numbers.map((n) => `i${n}: issue(number: ${n}) { ...closing }`).join("\n    ");
  const query = `query($owner: String!, $name: String!) {\n  repository(owner: $owner, name: $name) {\n    ${aliases}\n  }\n}\n${FRAGMENT}`;
  const what = `GitHub GraphQL: reading the closing pull requests of ${numbers.length} issue(s) of ${upstream}`;
  const { data, errors } = await graphqlQuery<{ repository?: Record<string, RawRefs | null> | null }>(query, { owner, name }, what, options);
  if (errors.length > 0) {
    const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
    options.log?.(`backtest: GraphQL answered with errors, so the issues it gave nothing for are read through their timelines: ${errors[0]?.message}${more}`);
  }
  const found = new Map<number, ClosingRefs | undefined>();
  for (const n of numbers) {
    const raw = data.repository?.[`i${n}`];
    found.set(n, raw === undefined || raw === null ? undefined : refsOf(raw, upstream));
  }
  return found;
}

function refsOf(raw: RawRefs, upstream: string): ClosingRefs {
  const merged = (raw.closedByPullRequestsReferences?.nodes ?? [])
    .flatMap((node) =>
      node?.merged === true && node.mergeCommit !== null && node.repository.nameWithOwner.toLowerCase() === upstream.toLowerCase()
        ? [{ number: node.number, mergeSha: node.mergeCommit.oid }]
        : [],
    )
    .sort((a, b) => a.number - b.number);
  const closer = raw.timelineItems?.nodes?.at(-1)?.closer;
  if (closer?.__typename === "Commit" && typeof closer.oid === "string") {
    return { merged, closer: { commit: closer.oid } };
  }
  if (closer?.__typename === "PullRequest" && typeof closer.number === "number") {
    return { merged, closer: { pr: closer.number } };
  }
  return { merged };
}
