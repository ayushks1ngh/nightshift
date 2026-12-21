import { describe, expect, it } from "vitest";
import { closingRefs } from "../src/backtest/closing-pr.js";
import { graphqlQuery } from "../src/github/graphql.js";
import { instantRetry } from "./helpers.js";

const API = "https://api.example";

/** A GraphQL endpoint that gives each answer in turn, as `[status, body]`. */
function endpoint(...answers: [number, unknown][]) {
  const urls: string[] = [];
  const fetch = (async (url: string) => {
    urls.push(url);
    const [status, body] = answers.shift() ?? [500, {}];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, urls };
}

describe("graphqlQuery", () => {
  it("sends only queries", async () => {
    const { fetch, urls } = endpoint();
    await expect(graphqlQuery("mutation { addStar }", {}, "GitHub GraphQL: x", { token: "t", fetch, api: API })).rejects.toThrow("only GraphQL queries may be sent");
    expect(urls).toEqual([]);
  });

  it("tries again after an HTTP 502 and after a GraphQL time-out, then returns the data", async () => {
    const retry = instantRetry();
    const { fetch, urls } = endpoint([502, {}], [200, { data: null, errors: [{ message: "Something went wrong while executing your query. This may be the result of a timeout" }] }], [200, { data: { ok: 1 } }]);
    expect(await graphqlQuery("query { ok }", {}, "GitHub GraphQL: x", { token: "t", fetch, api: API, retry })).toEqual({ data: { ok: 1 }, errors: [] });
    expect(urls).toEqual([`${API}/graphql`, `${API}/graphql`, `${API}/graphql`]);
    expect(retry.lines).toHaveLength(2);
  });

  it("fails on an answer without data, naming no error when GitHub gave none", async () => {
    const retry = instantRetry();
    await expect(graphqlQuery("query { ok }", {}, "GitHub GraphQL: x", { token: "t", fetch: endpoint([200, null]).fetch, api: API, retry })).rejects.toThrow(
      "GitHub GraphQL: x failed: the answer has no data",
    );
    expect(retry.lines).toEqual([]);
  });
});

describe("closingRefs", () => {
  it("refuses an empty batch, a batch over 50 and a number that is not an issue number", async () => {
    const options = { token: "t", fetch: endpoint().fetch, api: API };
    await expect(closingRefs("psf/black", [], options)).rejects.toThrow("expected 1 to 50 issue numbers, got none");
    await expect(closingRefs("psf/black", Array.from({ length: 51 }, (_, i) => i + 1), options)).rejects.toThrow("expected 1 to 50");
    await expect(closingRefs("psf/black", [1.5], options)).rejects.toThrow("got 1.5");
  });

  it("treats a missing repository as nothing known for any issue", async () => {
    const { fetch } = endpoint([200, { data: { repository: null }, errors: [{ message: "Could not resolve to a Repository" }] }]);
    const logs: string[] = [];
    const refs = await closingRefs("psf/black", [7], { token: "t", fetch, api: API, log: (m) => logs.push(m) });
    expect([...refs]).toEqual([[7, undefined]]);
    expect(logs).toHaveLength(1);
  });
});
