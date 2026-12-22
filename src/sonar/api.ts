import { requestJson } from "../http.js";
import type { RetryOptions } from "../net/retry.js";

export const SONARCLOUD = "https://sonarcloud.io";

/** A SonarQube Cloud project and a user token (sent as the basic-auth user). Never logged. */
export interface Sonar {
  projectKey: string;
  token: string;
  fetch?: typeof fetch;
  api?: string;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

export interface PrAnalysis {
  /** The PR number, as a string. */
  key: string;
  analysisDate?: string;
  commitSha?: string;
}

export interface GateCondition {
  status: string;
  metricKey: string;
  comparator?: string;
  errorThreshold?: string;
  actualValue?: string;
}

export interface GateStatus {
  /** `OK`, `ERROR`, or `NONE` while there is no result. */
  status: string;
  conditions: GateCondition[];
}

export interface SonarIssue {
  rule: string;
  severity?: string;
  type?: string;
  message: string;
  component: string;
  line?: number;
}

function get<T>(sonar: Sonar, path: string, what: string): Promise<T> {
  return requestJson<T>(
    `${sonar.api ?? SONARCLOUD}${path}`,
    { headers: { authorization: `Basic ${Buffer.from(`${sonar.token}:`).toString("base64")}`, accept: "application/json" } },
    `SonarQube: ${what}`,
    { fetch: sonar.fetch, retry: sonar.retry },
  );
}

const key = (sonar: Sonar) => encodeURIComponent(sonar.projectKey);

/** The project's analysed pull requests. */
export async function pullRequestAnalyses(sonar: Sonar): Promise<PrAnalysis[]> {
  const raw = await get<{ pullRequests?: { key: string; analysisDate?: string; commit?: { sha?: string } }[] }>(
    sonar,
    `/api/project_pull_requests/list?project=${key(sonar)}`,
    "listing pull request analyses",
  );
  return (raw.pullRequests ?? []).map((pr) => ({
    key: pr.key,
    ...(pr.analysisDate === undefined ? {} : { analysisDate: pr.analysisDate }),
    ...(pr.commit?.sha === undefined ? {} : { commitSha: pr.commit.sha }),
  }));
}

/** The quality gate of one pull request. */
export async function gateStatus(sonar: Sonar, prNumber: number): Promise<GateStatus> {
  const raw = await get<{ projectStatus: { status: string; conditions?: GateCondition[] } }>(
    sonar,
    `/api/qualitygates/project_status?projectKey=${key(sonar)}&pullRequest=${prNumber}`,
    `reading the quality gate of PR ${prNumber}`,
  );
  return { status: raw.projectStatus.status, conditions: raw.projectStatus.conditions ?? [] };
}

/** The open issues SonarQube found in one pull request (first page of 100). */
export async function newIssues(sonar: Sonar, prNumber: number): Promise<SonarIssue[]> {
  const raw = await get<{ issues?: SonarIssue[] }>(
    sonar,
    `/api/issues/search?componentKeys=${key(sonar)}&pullRequest=${prNumber}&resolved=false&ps=100`,
    `listing the issues of PR ${prNumber}`,
  );
  return raw.issues ?? [];
}

/** The rules behind a pull request's open issues, each once, with SonarQube's own name for the rule when it gives one. */
export async function newIssueRules(sonar: Sonar, prNumber: number): Promise<{ key: string; name?: string }[]> {
  const raw = await get<{ issues?: SonarIssue[]; rules?: { key: string; name?: string }[] }>(
    sonar,
    `/api/issues/search?componentKeys=${key(sonar)}&pullRequest=${prNumber}&resolved=false&ps=100&additionalFields=rules`,
    `listing the broken rules of PR ${prNumber}`,
  );
  const names = new Map((raw.rules ?? []).map((rule) => [rule.key, rule.name]));
  return [...new Set((raw.issues ?? []).map((issue) => issue.rule))].map((rule) => {
    const name = names.get(rule);
    return { key: rule, ...(name === undefined ? {} : { name }) };
  });
}

/** The PR's new-code coverage measures (`new_coverage`, `new_uncovered_lines`) that SonarQube has. */
export async function newCoverage(sonar: Sonar, prNumber: number): Promise<Record<string, string>> {
  const raw = await get<{ component?: { measures?: { metric: string; value?: string; period?: { value?: string } }[] } }>(
    sonar,
    `/api/measures/component?component=${key(sonar)}&pullRequest=${prNumber}&metricKeys=new_coverage,new_uncovered_lines`,
    `reading the coverage of PR ${prNumber}`,
  );
  const result: Record<string, string> = {};
  for (const measure of raw.component?.measures ?? []) {
    const value = measure.value ?? measure.period?.value;
    if (value !== undefined) {
      result[measure.metric] = value;
    }
  }
  return result;
}
