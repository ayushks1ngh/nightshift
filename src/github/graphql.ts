import { requestJson } from "../http.js";
import { isTransient, outsideError, withRetry, type RetryOptions } from "../net/retry.js";
import { GITHUB_API } from "./api.js";

export interface GraphqlOptions {
  /** GitHub's GraphQL API needs a token; used read-only and never logged. */
  token: string;
  fetch?: typeof fetch;
  /** The REST API root; GraphQL answers at `<api>/graphql`. */
  api?: string;
  /** How a transient failure is retried; injected in tests. */
  retry?: RetryOptions;
}

/** One entry of a GraphQL answer's `errors`. */
export interface GraphqlProblem {
  message: string;
  type?: string;
  path?: (string | number)[];
}

/** A GraphQL answer that came back with HTTP 200 but without usable data. */
export class GraphqlError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
    this.name = "GraphqlError";
  }
}

// How GitHub words a query that ran out of time; another try can succeed.
const TRANSIENT_PROBLEM = /timeout|timed out|something went wrong/i;
const defaultTransient = (error: unknown) => outsideError(error)?.exhausted !== true && isTransient(error);

/**
 * Runs one read-only GraphQL query, tried again after a transient failure. GitHub reports query
 * errors in an `errors` array with HTTP 200: with no data, or when rate limited, that is an error
 * (`GraphqlError`); otherwise the data comes back with the errors, for the caller to judge.
 */
export async function graphqlQuery<T>(
  query: string,
  variables: Record<string, unknown>,
  what: string,
  options: GraphqlOptions,
): Promise<{ data: T; errors: GraphqlProblem[] }> {
  // The crew only reads through GraphQL.
  if (!/^\s*query\b/.test(query)) {
    throw new Error(`${what}: only GraphQL queries may be sent`);
  }
  const init: RequestInit = {
    method: "POST",
    headers: {
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "hindsight-night-crew",
      authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({ query, variables }),
  };
  const once = async () => {
    const answer =
      (await requestJson<{ data?: T | null; errors?: GraphqlProblem[] } | null>(`${options.api ?? GITHUB_API}/graphql`, init, what, {
        fetch: options.fetch,
        retry: options.retry,
      })) ?? {};
    const errors = Array.isArray(answer.errors) ? answer.errors : [];
    const limited = errors.some((problem) => problem.type === "RATE_LIMITED");
    if (answer.data === undefined || answer.data === null || limited) {
      const said = errors.map((problem) => problem.message).join("; ") || "the answer has no data";
      throw new GraphqlError(`${what} failed: ${said.slice(0, 300)}`, limited || errors.some((problem) => TRANSIENT_PROBLEM.test(problem.message)));
    }
    return { data: answer.data, errors };
  };
  const transient = options.retry?.transient ?? defaultTransient;
  return withRetry(what, once, { ...options.retry, transient: (error) => (error instanceof GraphqlError ? error.transient : transient(error)) });
}
