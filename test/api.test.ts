import { describe, expect, it } from "vitest";
import { createComment, createPr, findOpenPr, jobLog } from "../src/github/api.js";
import { requestJson } from "../src/http.js";
import { gateStatus, newCoverage, newIssues, pullRequestAnalyses } from "../src/sonar/api.js";
import { memoryApi } from "./fakes/api.js";
import { instantRetry } from "./helpers.js";

describe("requestJson", () => {
  it("names the call and the status on an HTTP error, with the start of the answer", async () => {
    const fetch = (async () => new Response("rate limited", { status: 403 })) as typeof globalThis.fetch;
    await expect(requestJson("https://x.test/a", {}, "GitHub: reading", { fetch })).rejects.toThrow("GitHub: reading failed: HTTP 403: rate limited");
  });

  it("names the call on a network error or time-out, after trying it 5 times", async () => {
    let calls = 0;
    const fetch = (async () => {
      calls++;
      throw new Error("The operation was aborted due to timeout");
    }) as typeof globalThis.fetch;
    const retry = instantRetry();
    await expect(requestJson("https://x.test/a", {}, "SonarQube: reading", { fetch, retry })).rejects.toThrow(
      "SonarQube: reading failed: The operation was aborted due to timeout",
    );
    expect(calls).toBe(5);
    expect(retry.lines[0]).toBe("SonarQube: reading: try 1 of 5 failed: SonarQube: reading failed: The operation was aborted due to timeout; trying again in 2 s");
  });

  it("retries a GET after a 502 and returns the answer, but sends a POST once", async () => {
    const answers = [new Response("bad gateway", { status: 502 }), new Response('{"ok":true}')];
    const fetch = (async () => answers.shift() as Response) as typeof globalThis.fetch;
    const retry = instantRetry();
    expect(await requestJson("https://x.test/a", {}, "GitHub: reading", { fetch, retry })).toEqual({ ok: true });
    expect(retry.waits).toEqual([2000]);
    let posts = 0;
    const failing = (async () => {
      posts++;
      return new Response("down", { status: 503 });
    }) as typeof globalThis.fetch;
    await expect(requestJson("https://x.test/a", { method: "POST" }, "GitHub: writing", { fetch: failing, retry })).rejects.toThrow("HTTP 503");
    expect(posts).toBe(1);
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
    let tries = 0;
    const down = (async () => {
      tries++;
      throw new Error("ECONNRESET");
    }) as typeof fetch;
    const retry = instantRetry();
    await expect(jobLog({ repo: "o/r", token: "t", fetch: down, retry }, 1)).rejects.toThrow("GitHub: reading the log of job 1 failed: ECONNRESET");
    expect(tries).toBe(5);
  });

  it("retries a job log's redirect after a blip, and follows it without the token", async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    let first = true;
    const fetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: (init.headers as Record<string, string> | undefined)?.authorization });
      if (url.endsWith("/logs")) {
        if (first) {
          first = false;
          return new Response("busy", { status: 503 });
        }
        return new Response(null, { status: 302, headers: { location: "https://blob.test/log" } });
      }
      return new Response("from the blob");
    }) as unknown as typeof globalThis.fetch;
    expect(await jobLog({ repo: "o/r", token: "t", fetch, retry: instantRetry() }, 7)).toBe("from the blob");
    expect(seen.map((s) => s.auth)).toEqual(["Bearer t", "Bearer t", undefined]);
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
