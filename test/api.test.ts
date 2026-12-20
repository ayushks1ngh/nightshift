import { describe, expect, it } from "vitest";
import { createComment, createPr, findOpenPr, jobLog } from "../src/github/api.js";
import { requestJson } from "../src/http.js";
import { gateStatus, newCoverage, newIssues, pullRequestAnalyses } from "../src/sonar/api.js";
import { memoryApi } from "./fakes/api.js";

describe("requestJson", () => {
  it("names the call and the status on an HTTP error, with the start of the answer", async () => {
    const fetch = (async () => new Response("rate limited", { status: 403 })) as typeof globalThis.fetch;
    await expect(requestJson("https://x.test/a", {}, "GitHub: reading", { fetch })).rejects.toThrow("GitHub: reading failed: HTTP 403: rate limited");
  });

  it("names the call on a network error or time-out", async () => {
    const fetch = (async () => {
      throw new Error("The operation was aborted due to timeout");
    }) as typeof globalThis.fetch;
    await expect(requestJson("https://x.test/a", {}, "SonarQube: reading", { fetch })).rejects.toThrow(
      "SonarQube: reading failed: The operation was aborted due to timeout",
    );
  });

  it("names the call when the answer is not JSON", async () => {
    const fetch = (async () => new Response("<html>")) as typeof globalThis.fetch;
    await expect(requestJson("https://x.test/a", {}, "GitHub: x", { fetch })).rejects.toThrow("GitHub: x failed: the answer is not JSON");
  });
});

describe("GitHub API", () => {
  it("refuses to send text that mentions upstream", async () => {
    const api = memoryApi();
    const gh = { repo: "ayushks1ngh/black", token: "t", fetch: api.fetch };
    await expect(createPr(gh, { title: "Fix psf/black#1", body: "", head: "h", base: "main" })).rejects.toThrow("refusing to send a PR title");
    await expect(createPr(gh, { title: "t", body: "see https://github.com/psf/black/pull/2", head: "h", base: "main" })).rejects.toThrow(
      "refusing to send a PR body",
    );
    await expect(createComment(gh, 1, "psf/black#3")).rejects.toThrow("refusing to send a PR comment");
    expect(api.calls).toEqual([]);
    expect(await findOpenPr(gh, "h")).toBeUndefined();
  });

  it("reads a job log that is served directly, and fails clearly otherwise", async () => {
    const direct = (async () => new Response("the log")) as typeof fetch;
    expect(await jobLog({ repo: "o/r", token: "t", fetch: direct }, 1)).toBe("the log");
    const missing = (async () => new Response("gone", { status: 410 })) as typeof fetch;
    await expect(jobLog({ repo: "o/r", token: "t", fetch: missing }, 1)).rejects.toThrow("GitHub: reading the log of job 1 failed: HTTP 410");
    const down = (async () => {
      throw new Error("ECONNRESET");
    }) as typeof fetch;
    await expect(jobLog({ repo: "o/r", token: "t", fetch: down }, 1)).rejects.toThrow("GitHub: reading the log of job 1 failed: ECONNRESET");
  });
});

describe("SonarQube API", () => {
  it("sends the token as the basic-auth user and reads empty answers", async () => {
    const api = memoryApi();
    const sonar = { projectKey: "ayushks1ngh_black", token: "sq", fetch: api.fetch };
    expect(await pullRequestAnalyses(sonar)).toEqual([]);
    expect(await gateStatus(sonar, 1)).toEqual({ status: "NONE", conditions: [] });
    expect(await newIssues(sonar, 1)).toEqual([]);
    expect(await newCoverage(sonar, 1)).toEqual({});
    expect(api.headers[0]?.authorization).toBe(`Basic ${Buffer.from("sq:").toString("base64")}`);
    expect(api.calls).toEqual([
      "GET /api/project_pull_requests/list?project=ayushks1ngh_black",
      "GET /api/qualitygates/project_status?projectKey=ayushks1ngh_black&pullRequest=1",
      "GET /api/issues/search?componentKeys=ayushks1ngh_black&pullRequest=1&resolved=false&ps=100",
      "GET /api/measures/component?component=ayushks1ngh_black&pullRequest=1&metricKeys=new_coverage,new_uncovered_lines",
    ]);
  });
});
