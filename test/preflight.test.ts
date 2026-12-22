import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findNightProcesses,
  maskSecrets,
  nodeAtLeast,
  preflightChecks,
  preflightMain,
  runPreflight,
  sleepAdvice,
  type Check,
  type PreflightDeps,
} from "../src/preflight.js";
import { getTarget, type TargetConfig } from "../src/target/config.js";
import type { ExecResult } from "../src/target/exec.js";
import { tempDir } from "./helpers.js";

const config = getTarget("ayushks1ngh/black");
const GH_TOKEN = "fake-github-secretvalue";
const SQ_TOKEN = "fake-sonar-secretvalue";
const REPO = "https://api.github.com/repos/ayushks1ngh/black";
const WORKFLOWS = `${REPO}/actions/workflows?per_page=100`;
const VALIDATE = "https://sonarcloud.io/api/authentication/validate";
const GRAPHQL = "https://api.github.com/graphql";

type Answers = Record<string, { body: unknown; status?: number }>;

/**
 * What GitHub says about a target's known fixes. By default every PR exists and closed its issue;
 * `gone` PRs answer 404, and `closers` names another PR, or none, as what closed an issue.
 */
function knownFixAnswers(target: TargetConfig, { gone = [], closers = {} }: { gone?: number[]; closers?: Record<number, number | undefined> } = {}): Answers {
  const answers: Answers = {};
  const repository: Record<string, unknown> = {};
  for (const { issue, pr } of target.knownFixes) {
    const closer = issue in closers ? closers[issue] : gone.includes(pr) ? undefined : pr;
    const api = `https://api.github.com/repos/${target.upstream}`;
    answers[`${api}/pulls/${pr}`] = gone.includes(pr) ? { body: { message: "Not Found" }, status: 404 } : { body: { number: pr, merged: true } };
    answers[`${api}/issues/${issue}/timeline?per_page=100`] = { body: [{ event: "closed", commit_id: null }] };
    repository[`i${issue}`] = {
      closedByPullRequestsReferences: {
        nodes: closer === undefined ? [] : [{ number: closer, merged: true, mergeCommit: { oid: "a".repeat(40) }, repository: { nameWithOwner: target.upstream } }],
      },
      timelineItems: { nodes: [] },
    };
  }
  answers[GRAPHQL] = { body: { data: { repository } } };
  return answers;
}

const MINER_PASS =
  "✓ Backtest miner: found PR 5518 as the fix for upstream issue 458 (through GraphQL), PR 5660 as the fix for upstream issue 638 (through GraphQL), " +
  "PR 5558 as the fix for upstream issue 3497 (through GraphQL), PR 5748 as the fix for upstream issue 5721 (through GraphQL)";

const healthy: Answers = {
  [REPO]: { body: { permissions: { push: true } } },
  [VALIDATE]: { body: { valid: true } },
  [WORKFLOWS]: { body: { workflows: [{ name: "hindsight-ci", state: "active" }, { name: "Test", state: "disabled_manually" }] } },
  ...knownFixAnswers(config),
};

function fakeDeps(over: Partial<PreflightDeps> = {}, answers: Answers = healthy) {
  const seen: { command: string; args: readonly string[]; env?: Record<string, string> }[] = [];
  const auth: string[] = [];
  const deps: PreflightDeps = {
    env: { GITHUB_TOKEN: GH_TOKEN, SONAR_TOKEN: SQ_TOKEN, HOME: "/home/u", PATH: "/bin" },
    exec: async (command, args, options): Promise<ExecResult> => {
      seen.push({ command, args, env: options.env as Record<string, string> });
      return { code: 0, stdout: "ready\n", stderr: "", timedOut: false };
    },
    fetch: (async (url: string, init: RequestInit) => {
      auth.push((init.headers as Record<string, string>).authorization ?? "");
      const answer = answers[url];
      if (answer === undefined) {
        throw new Error(`unexpected ${url}`);
      }
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
    }) as unknown as typeof fetch,
    nodeVersion: "22.18.0",
    onPath: () => true,
    freeBytes: () => 50 * 1024 ** 3,
    otherNights: () => [],
    isWsl: () => false,
    ...over,
  };
  return { deps, seen, auth };
}

async function run(deps: PreflightDeps): Promise<{ code: number; text: string }> {
  const out: string[] = [];
  const code = await runPreflight(preflightChecks(config, deps), (t) => out.push(t), deps.env);
  return { code, text: out.join("") };
}

describe("pre-flight", () => {
  it("passes when everything is in place, with only the sleep warning", async () => {
    const { deps, seen, auth } = fakeDeps();
    const { code, text } = await run(deps);
    expect(code).toBe(0);
    expect(text.split("\n").filter((line) => /^[✓✗!] /.test(line))).toEqual([
      "✓ Node: Node 22.18.0 (need 22.18 or later)",
      "✓ Tirion on PATH: tirion is on PATH",
      "✓ tirion doctor: tirion doctor exited 0",
      "✓ Tirion model login: a one-line prompt answered within 60 s",
      "✓ GitHub push access: GITHUB_TOKEN can push to ayushks1ngh/black",
      "✓ SonarQube token: SONAR_TOKEN is valid",
      "✓ Fork workflows: hindsight-ci is active; upstream workflows are disabled",
      MINER_PASS,
      "✓ Disk space: 50.0 GB free",
      "✓ No other night: no other night is running",
      "! Sleep: the machine may sleep during the night and stop the crew.",
    ]);
    expect(text).toContain("systemd-inhibit --what=sleep:idle:handle-lid-switch");
    expect(text).toContain("Pre-flight passed.\n");
    // Tirion gets HOME, PATH and LANG only: never a token.
    expect(seen.map((s) => s.args[0])).toEqual(["doctor", "--prompt"]);
    expect(seen.every((s) => !JSON.stringify(s.env).includes("secret"))).toBe(true);
    expect(auth).toContain(`Bearer ${GH_TOKEN}`);
    expect(text).not.toContain("secretvalue");
  });

  it("fails with a reason for each broken must-pass check, and never prints a token", async () => {
    const { deps } = fakeDeps(
      {
        nodeVersion: "22.11.0",
        freeBytes: () => 2 * 1024 ** 3,
        otherNights: () => [{ pid: 42, commandLine: "node src/night.ts" }],
        exec: async () => ({ code: 1, stdout: "", stderr: `bad login for ${GH_TOKEN}\n`, timedOut: false }),
      },
      {
        [REPO]: { body: { permissions: { push: false } } },
        [VALIDATE]: { body: { valid: false } },
        [WORKFLOWS]: { body: { workflows: [{ name: "hindsight-ci", state: "active" }, { name: "Test", state: "active" }] } },
        // What the fork-only token did to the miner: no link through GraphQL, none in the timeline.
        ...knownFixAnswers(config, { closers: { 458: undefined, 638: undefined, 3497: undefined, 5721: undefined } }),
      },
    );
    const { code, text } = await run(deps);
    expect(code).toBe(1);
    expect(text).toContain("✗ Node: Node 22.11.0 is older than 22.18; run nvm use");
    expect(text).toContain("✗ tirion doctor: tirion doctor exited 1: bad login for ***");
    expect(text).toContain("✗ GitHub push access: GITHUB_TOKEN has no push access to ayushks1ngh/black");
    expect(text).toContain("✗ SonarQube token: SONAR_TOKEN is not valid");
    expect(text).toContain("✗ Fork workflows: upstream workflows still active: Test");
    expect(text).toContain("✗ Disk space: 2.0 GB free; a night needs at least 10.0 GB");
    expect(text).toContain("✗ No other night: another night is running: pid 42");
    expect(text).toContain("✗ Tirion model login: a one-line prompt exited 1: bad login for ***");
    expect(text).toContain(
      "✗ Backtest miner: expected PR 5518 as the fix for upstream issue 458, but no merged pull request of the project references it; expected PR 5660 ",
    );
    expect(text).toContain("; the backtest miner may miss fixes\n");
    expect(text).toContain("Pre-flight failed: 9 check(s) must be fixed before the night.\n");
    expect(text).not.toContain("secretvalue");
  });

  it("reports missing tokens, a missing tirion, a timeout, a missing workflow and an API error", async () => {
    const missing = fakeDeps({ env: { PATH: "/bin" }, onPath: () => false });
    const a = await run(missing.deps);
    expect(a.text).toContain("✗ Tirion on PATH: tirion is not on PATH");
    expect(a.text).toContain("✗ tirion doctor: tirion is not on PATH");
    expect(a.text).toContain("✗ GitHub push access: GITHUB_TOKEN is not set, in the environment or in .env");
    expect(a.text).toContain("✗ SonarQube token: SONAR_TOKEN is not set, in the environment or in .env");
    expect(a.text).toContain("✗ Fork workflows: GITHUB_TOKEN is not set, so the fork's workflows cannot be read");
    expect(a.text).toContain("✗ Backtest miner: GITHUB_TOKEN is not set, so the miner cannot be checked with it");
    expect(a.text).toContain("Turn off sleep and hibernation");

    const slow = fakeDeps(
      { exec: async () => ({ code: -1, stdout: "", stderr: "", timedOut: true }), isWsl: () => true, onPath: (n) => n === "tirion" },
      { ...healthy, [REPO]: { body: {}, status: 401 }, [WORKFLOWS]: { body: { workflows: [] } } },
    );
    const b = await run(slow.deps);
    expect(b.text).toContain("✗ Tirion model login: a one-line prompt did not finish within 60 s");
    expect(b.text).toContain("✗ GitHub push access: GitHub: reading ayushks1ngh/black failed: HTTP 401");
    expect(b.text).toContain("✗ Fork workflows: hindsight-ci is missing on ayushks1ngh/black");
    expect(b.text).toContain(MINER_PASS);
    expect(b.text).toContain("powercfg /change standby-timeout-ac 0");
    expect(b.text).not.toContain("systemd-inhibit");
  });

  it("counts only must-pass failures, and turns a throwing check into a failure", async () => {
    const checks: Check[] = [
      { name: "warn", mustPass: false, run: async () => ({ ok: false, detail: "careful" }) },
      {
        name: "boom",
        mustPass: true,
        run: async () => {
          throw new Error("token abcd1234 leaked");
        },
      },
    ];
    const out: string[] = [];
    expect(await runPreflight(checks, (t) => out.push(t), { MY_KEY: "abcd1234" })).toBe(1);
    expect(out).toEqual(["! warn: careful\n", "✗ boom: token *** leaked\n", "Pre-flight failed: 1 check(s) must be fixed before the night.\n"]);
    expect(await runPreflight([checks[0] as Check], () => undefined, {})).toBe(0);
  });
});

describe("the backtest miner check", () => {
  const packaging = getTarget("ayushks1ngh/packaging");

  /** Runs only the miner check; returns the exit code and its line. */
  async function miner(target: TargetConfig, answers: Answers): Promise<{ code: number; line: string }> {
    const { deps } = fakeDeps({}, answers);
    const out: string[] = [];
    const code = await runPreflight(
      preflightChecks(target, deps).filter((check) => check.name === "Backtest miner"),
      (t) => out.push(t),
      deps.env,
    );
    return { code, line: (out[0] ?? "").trimEnd() };
  }

  it("passes when every known fix resolves to its PR", async () => {
    expect(await miner(config, knownFixAnswers(config))).toEqual({ code: 0, line: MINER_PASS });
  });

  it("fails when a PR that still exists is not the one found, even when other known fixes resolve", async () => {
    expect(await miner(config, knownFixAnswers(config, { closers: { 638: 9999 } }))).toEqual({
      code: 1,
      line: "✗ Backtest miner: expected PR 5660 as the fix for upstream issue 638, but found PR 9999; the backtest miner may miss fixes",
    });
  });

  it("skips a known fix whose PR was deleted upstream, and names it", async () => {
    expect(await miner(config, knownFixAnswers(config, { gone: [5518, 5660, 5558] }))).toEqual({
      code: 0,
      line:
        "✓ Backtest miner: found PR 5748 as the fix for upstream issue 5721 (through GraphQL); " +
        "skipped, as the PR no longer exists upstream: issue 458 (PR 5518), issue 638 (PR 5660), issue 3497 (PR 5558)",
    });
  });

  it("still fails on a wrong PR when another known fix is skipped", async () => {
    expect(await miner(config, knownFixAnswers(config, { gone: [5518], closers: { 638: undefined } }))).toEqual({
      code: 1,
      line:
        "✗ Backtest miner: expected PR 5660 as the fix for upstream issue 638, but no merged pull request of the project references it; " +
        "the backtest miner may miss fixes; skipped, as the PR no longer exists upstream: issue 458 (PR 5518)",
    });
  });

  it("warns, without failing, when every known fix is skipped, on each target", async () => {
    const warning = "! Backtest miner: not checked, no known fix is left to check it with; add one to knownFixes in src/target/config.ts; skipped, as the PR no longer exists upstream: ";
    expect(await miner(config, knownFixAnswers(config, { gone: [5518, 5660, 5558, 5748] }))).toEqual({
      code: 0,
      line: `${warning}issue 458 (PR 5518), issue 638 (PR 5660), issue 3497 (PR 5558), issue 5721 (PR 5748)`,
    });
    expect(await miner(packaging, knownFixAnswers(packaging, { gone: [931] }))).toEqual({ code: 0, line: `${warning}issue 928 (PR 931)` });
  });

  it("fails, and skips nothing, when reading a PR fails with anything but a 404", async () => {
    const answers = { ...knownFixAnswers(config), "https://api.github.com/repos/psf/black/pulls/5518": { body: {}, status: 401 } };
    const { code, line } = await miner(config, answers);
    expect(code).toBe(1);
    expect(line).toContain("✗ Backtest miner: GitHub: reading PR 5518 of psf/black failed: HTTP 401");
    expect(line).not.toContain("skipped");
  });
});

describe("pre-flight helpers", () => {
  it("compares Node versions", () => {
    expect(nodeAtLeast("v22.18.0")).toBe(true);
    expect(nodeAtLeast("23.0.0")).toBe(true);
    expect(nodeAtLeast("22.17.9")).toBe(false);
    expect(nodeAtLeast("20.99.0")).toBe(false);
  });

  it("masks only secret-looking values of at least 4 characters, longest first", () => {
    const env = { GITHUB_TOKEN: "abcdef", SONAR_TOKEN: "abc", OTHER: "abcdef", API_KEY: "abcdefgh" };
    expect(maskSecrets("x abcdefgh abcdef abc", env)).toBe("x *** *** abc");
  });

  it("finds other night processes from /proc, not npm or the shell around them", () => {
    const temp = tempDir("proc-");
    try {
      const proc = (pid: string, argv: string[]) => {
        mkdirSync(join(temp.dir, pid));
        writeFileSync(join(temp.dir, pid, "cmdline"), `${argv.join("\0")}\0`);
      };
      proc("100", ["node", "--import", "tsx", "/w/src/night.ts", "--target", "a/b"]);
      proc("101", ["sh", "-c", "tsx src/night.ts"]);
      proc("102", ["node", "vitest"]);
      mkdirSync(join(temp.dir, "103"));
      mkdirSync(join(temp.dir, "self"));
      expect(findNightProcesses(temp.dir)).toEqual([{ pid: 100, commandLine: "node --import tsx /w/src/night.ts --target a/b" }]);
      expect(findNightProcesses(join(temp.dir, "missing"))).toEqual([]);
    } finally {
      temp.remove();
    }
  });

  it("advises systemd-inhibit and the Windows power plan where they apply", () => {
    const both = sleepAdvice(config, { onPath: () => true, isWsl: () => true });
    expect(both).toContain("npm run night -- --target ayushks1ngh/black --hours 7");
    expect(both).toContain("Windows power plan");
  });
});

describe("pre-flight for a backtest-only target", () => {
  const packaging = getTarget("ayushks1ngh/packaging");

  it("marks push access, SonarQube and the fork's workflows not needed, and still needs the backtest miner", async () => {
    // Only the miner's answers exist: a call to the fork or to SonarQube would throw "unexpected".
    const { deps } = fakeDeps({ env: { GITHUB_TOKEN: GH_TOKEN, HOME: "/home/u", PATH: "/bin" } }, knownFixAnswers(packaging));
    const out: string[] = [];
    const code = await preflightMain(["--target", packaging.key], deps, (t) => out.push(t));
    const text = out.join("");
    expect(code).toBe(0);
    expect(text.split("\n").filter((line) => /^[✓✗!-] /.test(line))).toEqual([
      "✓ Node: Node 22.18.0 (need 22.18 or later)",
      "✓ Tirion on PATH: tirion is on PATH",
      "✓ tirion doctor: tirion doctor exited 0",
      "✓ Tirion model login: a one-line prompt answered within 60 s",
      "- GitHub push access: not needed for backtests: ayushks1ngh/packaging is set up for backtests only",
      "- SonarQube token: not needed for backtests: ayushks1ngh/packaging is set up for backtests only",
      "- Fork workflows: not needed for backtests: ayushks1ngh/packaging is set up for backtests only",
      "✓ Backtest miner: found PR 931 as the fix for upstream issue 928 (through GraphQL)",
      "✓ Disk space: 50.0 GB free",
      "✓ No other night: no other night is running",
      "! Sleep: the machine may sleep during the night and stop the crew.",
    ]);
    expect(out[0]).toBe("Pre-flight for ayushks1ngh/packaging (backtests only)\n");
    expect(text).toContain("npm run night -- --target ayushks1ngh/packaging --backtest");
  });

  it("fails when the miner cannot be checked without a token", async () => {
    const { deps } = fakeDeps({ env: { HOME: "/home/u", PATH: "/bin" } }, {});
    const out: string[] = [];
    expect(await runPreflight(preflightChecks(packaging, deps), (t) => out.push(t), deps.env)).toBe(1);
    expect(out.join("")).toContain("✗ Backtest miner: GITHUB_TOKEN is not set, so the miner cannot be checked with it");
    expect(out.join("")).toContain("Pre-flight failed: 1 check(s)");
  });
});

describe("npm run preflight", () => {
  it("needs exactly --target and a known target", async () => {
    const out: string[] = [];
    const { deps } = fakeDeps();
    expect(await preflightMain([], deps, (t) => out.push(t))).toBe(2);
    expect(out[0]).toContain("usage: npm run preflight -- --target <owner>/<repo>");
    expect(await preflightMain(["--target", "octocat/x"], deps, (t) => out.push(t))).toBe(2);
    expect(out[1]).toContain('unknown target "octocat/x"');
    expect(await preflightMain(["--target", "ayushks1ngh/black"], deps, (t) => out.push(t))).toBe(0);
    expect(out[2]).toBe("Pre-flight for ayushks1ngh/black\n");
  });
});
