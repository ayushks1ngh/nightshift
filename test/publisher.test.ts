import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectClaimedError, openJournal, type Journal } from "../src/omega/effects.js";
import { authHeaderConfig, EFFECT_LEASE_MS, openPullRequest, prText, pushBranch } from "../src/roles/publisher.js";
import type { Exec } from "../src/target/exec.js";
import { memoryApi } from "./fakes/api.js";
import { instantRetry, tempDir } from "./helpers.js";

const TOKEN = "ghp_secret123";
const BRANCH = "hindsight/2026-12-20-ayushks1ngh-black/black-5691";

let temp: ReturnType<typeof tempDir>;
let journal: Journal & { close(): void };

beforeEach(async () => {
  temp = tempDir("publisher-");
  journal = await openJournal(join(temp.dir, "journal.sqlite"));
});

afterEach(() => {
  journal.close();
  temp.remove();
});

function recordingExec(pushResult = { code: 0, stdout: "", stderr: "", timedOut: false }) {
  const calls: string[][] = [];
  const exec: Exec = async (command, args) => {
    calls.push([command, ...args]);
    if (args.includes("rev-parse")) {
      return { code: 0, stdout: "abc123\n", stderr: "", timedOut: false };
    }
    return pushResult;
  };
  return { exec, calls };
}

describe("pushBranch", () => {
  it("pushes once per round with --force-with-lease, the token only in a -c header", async () => {
    const { exec, calls } = recordingExec();
    const push = (round: number) => pushBranch({ journal, taskId: "n/b", round, worktree: "/w", branch: BRANCH, token: TOKEN, exec });
    expect(await push(1)).toBe("abc123");
    expect(await push(1)).toBe("abc123");
    expect(await push(2)).toBe("abc123");
    const pushes = calls.filter((c) => c.includes("push"));
    expect(pushes).toHaveLength(2);
    expect(pushes[0]).toEqual(["git", "-c", authHeaderConfig(TOKEN), "push", "--quiet", "--force-with-lease", "--no-follow-tags", "origin", `${BRANCH}:refs/heads/${BRANCH}`]);
    expect(authHeaderConfig(TOKEN)).toBe(`http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    expect(pushes[0]?.some((arg) => arg.includes("https://"))).toBe(false);
  });

  it("fails with git's output and the token masked", async () => {
    const { exec } = recordingExec({ code: 128, stdout: "", stderr: `fatal: auth failed for ${TOKEN}`, timedOut: false });
    const error = await pushBranch({ journal, taskId: "n/b", round: 1, worktree: "/w", branch: BRANCH, token: TOKEN, exec }).catch((e: Error) => e);
    expect((error as Error).message).toContain(`git push of ${BRANCH} failed with exit 128: fatal: auth failed for ***`);
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("tries a push that failed on the network again inside one effect, but never a rejected push", async () => {
    const results = [
      { code: 128, stdout: "", stderr: "fatal: unable to access 'https://github.com/x/': Could not resolve host: github.com", timedOut: false },
      { code: 0, stdout: "", stderr: "", timedOut: false },
    ];
    const calls: string[][] = [];
    const exec: Exec = async (_command, args) => {
      calls.push([...args]);
      return args.includes("rev-parse") ? { code: 0, stdout: "abc123\n", stderr: "", timedOut: false } : (results.shift() as Awaited<ReturnType<Exec>>);
    };
    const retry = instantRetry();
    expect(await pushBranch({ journal, taskId: "n/b", round: 1, worktree: "/w", branch: BRANCH, token: TOKEN, exec, retry })).toBe("abc123");
    expect(calls.filter((c) => c.includes("push"))).toHaveLength(2);
    expect(retry.lines).toHaveLength(1);
    expect(retry.lines[0]).not.toContain(TOKEN);
    expect((await journal.list({ taskId: "n/b" })).map((step) => step.status)).toEqual(["succeeded"]);

    const rejected = recordingExec({ code: 1, stdout: "", stderr: " ! [rejected] b -> b (non-fast-forward)", timedOut: false });
    const again = instantRetry();
    await expect(
      pushBranch({ journal, taskId: "n/c", round: 1, worktree: "/w", branch: BRANCH, token: TOKEN, exec: rejected.exec, retry: again }),
    ).rejects.toThrow("non-fast-forward");
    expect(rejected.calls.filter((c) => c.includes("push"))).toHaveLength(1);
    expect(again.lines).toEqual([]);
  });

  it("refuses a branch name that mentions upstream", async () => {
    await expect(pushBranch({ journal, taskId: "n/b", round: 1, worktree: "/w", branch: "fix/psf/black#1", token: TOKEN })).rejects.toThrow(
      "refusing to send a branch name",
    );
  });
});

const TEXT = { title: "Hindsight: crash", body: "upstream issue 5691" };

describe("openPullRequest", () => {
  it("opens a PR into main once, after looking for an open one", async () => {
    const api = memoryApi();
    const github = { repo: "ayushks1ngh/black", token: TOKEN, fetch: api.fetch };
    const open = () => openPullRequest({ journal, taskId: "n/b", github, branch: BRANCH, base: "main", ...TEXT });
    expect(await open()).toEqual({ number: 1, created: true });
    expect(await open()).toEqual({ number: 1, created: false });
    expect(api.state.pulls).toEqual([expect.objectContaining({ number: 1, head: BRANCH, base: "main", title: TEXT.title, body: TEXT.body })]);
    expect(api.calls).toEqual([
      `GET /repos/ayushks1ngh/black/pulls?state=open&head=${encodeURIComponent(`ayushks1ngh:${BRANCH}`)}`,
      `GET /repos/ayushks1ngh/black/pulls?state=open&head=${encodeURIComponent(`ayushks1ngh:${BRANCH}`)}`,
      "POST /repos/ayushks1ngh/black/pulls",
      `GET /repos/ayushks1ngh/black/pulls?state=open&head=${encodeURIComponent(`ayushks1ngh:${BRANCH}`)}`,
    ]);
    expect(api.headers.every((h) => h.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("tries opening a PR again after a 502, looking first, and opens only one", async () => {
    const api = memoryApi();
    let failed = false;
    const fetch = (async (url: string, init: RequestInit) => {
      if (init.method === "POST" && !failed) {
        failed = true;
        return new Response("bad gateway", { status: 502 });
      }
      return api.fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    const retry = instantRetry();
    const github = { repo: "ayushks1ngh/black", token: TOKEN, fetch, retry };
    expect(await openPullRequest({ journal, taskId: "n/b", github, branch: BRANCH, base: "main", ...TEXT })).toEqual({ number: 1, created: true });
    expect(api.state.pulls).toHaveLength(1);
    expect(retry.lines).toEqual([
      `GitHub: opening a PR for ${BRANCH}: try 1 of 5 failed: GitHub: opening a PR for ${BRANCH} failed: HTTP 502: bad gateway; trying again in 2 s`,
    ]);
    expect((await journal.list({ taskId: "n/b" })).map((step) => step.status)).toEqual(["succeeded"]);
  });

  it("uses a PR that is already open, without the journal", async () => {
    const api = memoryApi();
    api.state.pulls.push({ number: 7, head: BRANCH, base: "main", title: "t", body: "b", sha: "s", state: "open" });
    const github = { repo: "ayushks1ngh/black", token: TOKEN, fetch: api.fetch };
    expect(await openPullRequest({ journal, taskId: "n/b", github, branch: BRANCH, base: "main", ...TEXT })).toEqual({ number: 7, created: false });
    expect(api.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    expect(await journal.list({ taskId: "n/b" })).toEqual([]);
  });

  it("throws EffectClaimedError, with the lease's end, while a dead attempt's claim is held", async () => {
    // The first attempt dies mid-call: the create never returns, so its claim stays in the journal.
    const api = memoryApi(undefined, { beforeCreate: () => new Promise(() => undefined) });
    const github = { repo: "ayushks1ngh/black", token: TOKEN, fetch: api.fetch };
    const input = { journal, taskId: "n/b", github, branch: BRANCH, base: "main", ...TEXT };
    void openPullRequest(input);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = Date.now();
    const error = await openPullRequest(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EffectClaimedError);
    const until = Date.parse((error as EffectClaimedError).until);
    expect(until).toBeGreaterThan(before + EFFECT_LEASE_MS - 5_000);
    expect(until).toBeLessThanOrEqual(Date.now() + EFFECT_LEASE_MS);
    expect((error as Error).message).toMatch(/effect open-pr of n\/b failed: Step open-pr is claimed by another driver until/);
    expect(api.state.pulls).toEqual([]);
  });
});

describe("prText", () => {
  it("writes the evidence with the upstream issue as plain text, never a link", () => {
    const text = prText({
      bugId: "black-5691",
      bugTitle: "Crash on `x` (see psf/black#5000)",
      triageReason: "a crash, as in https://github.com/psf/black/issues/1",
      testPath: "tests/hindsight/test_black_5691.py",
      testId: "tests/hindsight/test_black_5691.py::test_bug",
      culprit: { sha: "0123456789abcdef", subject: "Use `foo`" },
      fixSummary: "Fixes github.com/psf/black/pull/9 too.",
    });
    expect(text.title).toBe("Hindsight: Crash on `x` (see upstream issue 5000)");
    expect(text.body).toContain("for upstream issue 5691 (plain text, no link");
    expect(text.body).toContain("**Culprit:** `0123456789ab` `Use 'foo'`");
    expect(text.body).toContain("**Triage:** a crash, as in upstream issue 1");
    expect(text.body).toContain("**Fix:** Fixes upstream issue 9 too.");
    expect(text.body).toContain("Hindsight never merges");
    expect(`${text.title}\n${text.body}`).not.toMatch(/psf\/black#|github\.com\/psf\/black\/(issues|pull)\//);
  });

  it("says not a regression only when the Locator found that, and otherwise not found with its reason", () => {
    const text = prText({ bugId: "black-1", bugTitle: "t", testPath: "p", testId: "p::t", locateReason: "not a regression: fails at 22.1.0", fixSummary: "s" });
    expect(text.body).toContain("**Culprit:** not a regression: fails at 22.1.0\n");
    expect(text.body).toContain("**Triage:** a bug");
    const unsure = prText({ bugId: "black-1", bugTitle: "t", testPath: "p", testId: "p::t", locateReason: "could not tell: the test could not run at 22.1.0 (x)", fixSummary: "s" });
    expect(unsure.body).toContain("**Culprit:** not found (could not tell: the test could not run at 22.1.0 (x))\n");
    expect(prText({ bugId: "black-1", bugTitle: "t", testPath: "p", testId: "p::t", fixSummary: "s" }).body).toContain("**Culprit:** not found\n");
  });

  it("names what the fix also fixes as plain upstream issue numbers, and nothing when it fixes nothing else", () => {
    const text = prText({ bugId: "black-1", bugTitle: "t", testPath: "p", testId: "p::t", fixSummary: "s", alsoFixes: [12, 34] });
    expect(text.body).toContain("**Also fixes:** upstream issue 12, upstream issue 34. Their banked reproduction tests fail without this fix and pass with it.\n");
    expect(text.body).not.toMatch(/#12|#34|github\.com/);
    expect(prText({ bugId: "black-1", bugTitle: "t", testPath: "p", testId: "p::t", fixSummary: "s", alsoFixes: [] }).body).not.toContain("Also fixes");
  });
});
