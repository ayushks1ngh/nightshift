// An in-memory stand-in for the GitHub and SonarQube Cloud REST APIs, served through a fake `fetch`.
// `load` and `save` let a test keep the state in a file, so it survives a killed process.

export interface FakePull {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  sha: string;
  state: "open" | "closed";
  merged?: boolean;
}

export interface FakeRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  run_started_at: string;
  created_at: string;
}

export interface FakeState {
  owner: string;
  /** The head commit of each pushed branch; new PRs take their `sha` from it. */
  branches: Record<string, string>;
  pulls: FakePull[];
  comments: { pr: number; body: string }[];
  runs: FakeRun[];
  jobs: Record<string, { id: number; name: string; conclusion: string | null }[]>;
  logs: Record<string, string>;
  analyses: { key: string; analysisDate?: string; commit?: { sha: string } }[];
  gates: Record<string, { status: string; conditions?: unknown[] }>;
  issues: Record<string, unknown[]>;
  /** Rule names, given only when a call asks for `additionalFields=rules`. */
  rules?: { key: string; name: string }[];
  measures: Record<string, { metric: string; value?: string; period?: { value: string } }[]>;
}

export const emptyState = (owner = "ayushks1ngh"): FakeState => ({
  owner,
  branches: {},
  pulls: [],
  comments: [],
  runs: [],
  jobs: {},
  logs: {},
  analyses: [],
  gates: {},
  issues: {},
  measures: {},
});

export interface FakeApiOptions {
  load: () => FakeState;
  save: (state: FakeState) => void;
  /** Runs before a PR is created; may never return, to stand in for a crash mid-call. */
  beforeCreate?: (head: string) => Promise<void> | void;
  afterCreate?: (head: string) => Promise<void> | void;
  /** Answers every call to a path containing this text with this HTTP status. */
  failOn?: { path: string; status: number };
}

export interface FakeApi {
  fetch: typeof fetch;
  /** `<METHOD> <path and query>` per call. */
  calls: string[];
  /** Every request's headers, in order. */
  headers: Record<string, string>[];
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

export function fakeApi(options: FakeApiOptions): FakeApi {
  const calls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const where = `${url.pathname}${url.search}`;
    calls.push(`${method} ${where}`);
    headers.push({ ...(init.headers as Record<string, string>) });
    if (options.failOn !== undefined && where.includes(options.failOn.path)) {
      return new Response("down", { status: options.failOn.status });
    }
    const state = options.load();
    const q = url.searchParams;
    const path = url.pathname;

    if (url.hostname === "logs.example") {
      return new Response(state.logs[path.slice(1)] ?? "", { status: 200 });
    }
    let m: RegExpExecArray | null;
    if (method === "GET" && /\/repos\/[^/]+\/[^/]+\/pulls$/.test(path)) {
      const head = q.get("head") ?? "";
      return json(
        state.pulls
          .filter((p) => p.state === "open" && `${state.owner}:${p.head}` === head)
          .map((p) => ({ number: p.number, head: { sha: p.sha }, html_url: `https://github.test/pull/${p.number}` })),
      );
    }
    if (method === "GET" && (m = /\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(path)) !== null) {
      const pull = state.pulls.find((p) => p.number === Number(m?.[1]));
      return pull === undefined ? new Response("not found", { status: 404 }) : json({ number: pull.number, state: pull.state, merged: pull.merged === true });
    }
    if (method === "POST" && /\/repos\/[^/]+\/[^/]+\/pulls$/.test(path)) {
      const body = JSON.parse(String(init.body)) as { title: string; body: string; head: string; base: string };
      await options.beforeCreate?.(body.head);
      const fresh = options.load();
      const pr: FakePull = { number: fresh.pulls.length + 1, sha: fresh.branches[body.head] ?? "0".repeat(40), state: "open", ...body };
      fresh.pulls.push(pr);
      options.save(fresh);
      await options.afterCreate?.(body.head);
      return json({ number: pr.number, head: { sha: pr.sha }, html_url: `https://github.test/pull/${pr.number}` }, 201);
    }
    if ((m = /\/issues\/(\d+)\/comments$/.exec(path)) !== null) {
      const pr = Number(m[1]);
      if (method === "POST") {
        state.comments.push({ pr, body: (JSON.parse(String(init.body)) as { body: string }).body });
        options.save(state);
        return json({ id: state.comments.length }, 201);
      }
      return json(state.comments.filter((c) => c.pr === pr).map((c) => ({ body: c.body })));
    }
    if (path.endsWith("/actions/runs")) {
      return json({ workflow_runs: state.runs.filter((r) => r.head_sha === q.get("head_sha")) });
    }
    if ((m = /\/actions\/runs\/(\d+)\/jobs$/.exec(path)) !== null) {
      return json({ jobs: state.jobs[m[1] as string] ?? [] });
    }
    if ((m = /\/actions\/jobs\/(\d+)\/logs$/.exec(path)) !== null) {
      return new Response(null, { status: 302, headers: { location: `https://logs.example/${m[1]}` } });
    }
    if (path === "/api/project_pull_requests/list") {
      return json({ pullRequests: state.analyses });
    }
    if (path === "/api/qualitygates/project_status") {
      return json({ projectStatus: state.gates[q.get("pullRequest") ?? ""] ?? { status: "NONE" } });
    }
    if (path === "/api/issues/search") {
      const rules = q.get("additionalFields") === "rules" ? { rules: state.rules ?? [] } : {};
      return json({ issues: state.issues[q.get("pullRequest") ?? ""] ?? [], ...rules });
    }
    if (path === "/api/measures/component") {
      return json({ component: { measures: state.measures[q.get("pullRequest") ?? ""] ?? [] } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: fetchImpl as typeof fetch, calls, headers };
}

/** A fake API whose state lives in memory. */
export function memoryApi(state: FakeState = emptyState(), extra: Partial<FakeApiOptions> = {}): FakeApi & { state: FakeState } {
  const api = fakeApi({ load: () => state, save: () => undefined, ...extra });
  return { ...api, state };
}
