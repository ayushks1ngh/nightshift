import { mkdtempSync, readdirSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFixingPr, upstreamPrExists, type ReadOptions } from "./backtest/miner.js";
import { isEntryPoint } from "./entry.js";
import { requestJson } from "./http.js";
import type { Writer } from "./log.js";
import { GITHUB_API } from "./github/api.js";
import { loadDotEnv } from "./night.js";
import { CI_WORKFLOW } from "./lanes/gate.js";
import { SONARCLOUD } from "./sonar/api.js";
import { getTarget, isLive, type TargetConfig } from "./target/config.js";
import { exec as realExec, onPath, type Exec } from "./target/exec.js";
import { tirionEnv } from "./tirion/runner.js";

export const PREFLIGHT_USAGE = "usage: npm run preflight -- --target <owner>/<repo>";

/** Node must be at least this version (Omega needs 22.18). */
export const MIN_NODE = [22, 18] as const;
/** Free disk space a night needs: envs, worktrees, backtest workspaces. */
export const MIN_FREE_BYTES = 10 * 1024 ** 3;
/** The one-line Tirion prompt must answer within this time. */
export const PROMPT_MS = 60_000;
const DOCTOR_MS = 120_000;

/** One line of the checklist. `warn` lines never fail the run. */
export interface CheckResult {
  ok: boolean;
  detail: string;
  /** Not needed for this target, such as a live-only check on a backtest-only target (D57). */
  skipped?: boolean;
  /** The check could not tell either way: printed as a warning, even when the check must pass (D64). */
  warning?: boolean;
}

export interface Check {
  name: string;
  /** False for a warning: printed, never a reason to exit non-zero. */
  mustPass: boolean;
  run: () => Promise<CheckResult>;
}

export interface PreflightDeps {
  env: NodeJS.ProcessEnv;
  exec: Exec;
  fetch: typeof fetch;
  nodeVersion: string;
  onPath: (name: string) => boolean;
  freeBytes: (path: string) => number;
  /** Other running nights: their pids and command lines. */
  otherNights: () => { pid: number; commandLine: string }[];
  isWsl: () => boolean;
}

/** True when `version` (`22.18.0`) is at least `min`. */
export function nodeAtLeast(version: string, min: readonly [number, number] = MIN_NODE): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  return major > min[0] || (major === min[0] && minor >= min[1]);
}

/** Processes running `src/night.ts`, other than this one, from `/proc` (Linux). */
export function findNightProcesses(procRoot = "/proc"): { pid: number; commandLine: string }[] {
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return [];
  }
  const found: { pid: number; commandLine: string }[] = [];
  for (const entry of entries.filter((e) => /^\d+$/.test(e) && Number(e) !== process.pid)) {
    try {
      const argv = readFileSync(join(procRoot, entry, "cmdline"), "utf8").split("\0").filter(Boolean);
      // The node process itself (`node ... src/night.ts`), not the npm or sh wrappers around it.
      if (argv.some((arg) => arg.endsWith("src/night.ts")) && !argv.some((arg) => arg === "-c")) {
        found.push({ pid: Number(entry), commandLine: argv.join(" ") });
      }
    } catch {
      // The process ended while we looked, or is not ours to read.
    }
  }
  return found;
}

const isWslHost = () => {
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
};

export const realPreflightDeps = (): PreflightDeps => ({
  env: process.env,
  exec: realExec,
  fetch,
  nodeVersion: process.versions.node,
  onPath: (name) => onPath(name),
  freeBytes: (path) => {
    const stats = statfsSync(path);
    return stats.bavail * stats.bsize;
  },
  otherNights: () => findNightProcesses(),
  isWsl: isWslHost,
});

const pass = (detail: string): CheckResult => ({ ok: true, detail });
const notNeeded = (config: TargetConfig): CheckResult => ({
  ok: true,
  skipped: true,
  detail: `not needed for backtests: ${config.key} is set up for backtests only`,
});
const failed = (detail: string): CheckResult => ({ ok: false, detail });
const warned = (detail: string): CheckResult => ({ ok: true, warning: true, detail });
const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/**
 * Runs the miner on the target's known fixes. A pair whose PR is gone upstream (HTTP 404) says nothing
 * about the miner, so it is skipped and named; any other pair must resolve to its PR (D64).
 */
async function checkMiner(config: TargetConfig, options: ReadOptions): Promise<CheckResult> {
  const right: string[] = [];
  const wrong: string[] = [];
  const gone: string[] = [];
  for (const { issue, pr } of config.knownFixes) {
    if (!(await upstreamPrExists(config, pr, options))) {
      gone.push(`issue ${issue} (PR ${pr})`);
      continue;
    }
    const found = await findFixingPr(config, issue, options);
    if (typeof found !== "string" && found.number === pr) {
      right.push(`PR ${pr} as the fix for upstream issue ${issue} (through ${found.via === "graphql" ? "GraphQL" : "the timeline"})`);
    } else {
      const got = typeof found === "string" ? found : `found PR ${found.number}`;
      wrong.push(`expected PR ${pr} as the fix for upstream issue ${issue}, but ${got}`);
    }
  }
  const skipped = gone.length === 0 ? "" : `; skipped, as the PR no longer exists upstream: ${gone.join(", ")}`;
  if (wrong.length > 0) {
    return failed(`${wrong.join("; ")}; the backtest miner may miss fixes${skipped}`);
  }
  if (right.length === 0) {
    return warned(`not checked, no known fix is left to check it with; add one to knownFixes in src/target/config.ts${skipped}`);
  }
  return pass(`found ${right.join(", ")}${skipped}`);
}

/**
 * The checklist for a target, in the order it is printed. On a backtest-only target, the checks only
 * a live night needs (push access, SonarQube, the fork's workflows) say they are not needed; the
 * backtest miner check still applies (D57).
 */
export function preflightChecks(config: TargetConfig, deps: PreflightDeps): Check[] {
  const live = isLive(config);
  const liveOnly = (run: () => Promise<CheckResult>) => (live ? run : async () => notNeeded(config));
  const github = deps.env.GITHUB_TOKEN?.trim() ?? "";
  const sonar = deps.env.SONAR_TOKEN?.trim() ?? "";
  const ghHeaders = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "hindsight-night-crew",
    authorization: `Bearer ${github}`,
  };
  const tirion = async (name: string, args: string[], timeoutMs: number): Promise<CheckResult> => {
    if (!deps.onPath("tirion")) {
      return failed("tirion is not on PATH");
    }
    const cwd = mkdtempSync(join(tmpdir(), "hs-preflight-"));
    try {
      const result = await deps.exec("tirion", args, { cwd, timeoutMs, env: tirionEnv(deps.env) });
      if (result.timedOut) {
        return failed(`${name} did not finish within ${Math.round(timeoutMs / 1000)} s`);
      }
      const last = (result.stderr || result.stdout).trim().split("\n").at(-1) ?? "";
      return result.code === 0 ? pass(`${name} exited 0`) : failed(`${name} exited ${result.code}${last === "" ? "" : `: ${last}`}`);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
  return [
    {
      name: "Node",
      mustPass: true,
      run: async () =>
        nodeAtLeast(deps.nodeVersion)
          ? pass(`Node ${deps.nodeVersion} (need ${MIN_NODE.join(".")} or later)`)
          : failed(`Node ${deps.nodeVersion} is older than ${MIN_NODE.join(".")}; run nvm use`),
    },
    { name: "Tirion on PATH", mustPass: true, run: async () => (deps.onPath("tirion") ? pass("tirion is on PATH") : failed("tirion is not on PATH")) },
    { name: "tirion doctor", mustPass: true, run: () => tirion("tirion doctor", ["doctor"], DOCTOR_MS) },
    {
      name: "Tirion model login",
      mustPass: true,
      run: async () => {
        const result = await tirion("a one-line prompt", ["--prompt", "Reply with the single word: ready", "--timeout", String(PROMPT_MS / 1000), "-q"], PROMPT_MS);
        return result.ok ? pass("a one-line prompt answered within 60 s") : result;
      },
    },
    {
      name: "GitHub push access",
      mustPass: true,
      run: liveOnly(async () => {
        if (github === "") {
          return failed("GITHUB_TOKEN is not set, in the environment or in .env");
        }
        const repo = await requestJson<{ permissions?: { push?: boolean } }>(`${GITHUB_API}/repos/${config.fork}`, { headers: ghHeaders }, `GitHub: reading ${config.fork}`, {
          fetch: deps.fetch,
        });
        return repo.permissions?.push === true ? pass(`GITHUB_TOKEN can push to ${config.fork}`) : failed(`GITHUB_TOKEN has no push access to ${config.fork}`);
      }),
    },
    {
      name: "SonarQube token",
      mustPass: true,
      run: liveOnly(async () => {
        if (sonar === "") {
          return failed("SONAR_TOKEN is not set, in the environment or in .env");
        }
        const auth = `Basic ${Buffer.from(`${sonar}:`).toString("base64")}`;
        const answer = await requestJson<{ valid?: boolean }>(`${SONARCLOUD}/api/authentication/validate`, { headers: { authorization: auth } }, "SonarQube: validating the token", {
          fetch: deps.fetch,
        });
        return answer.valid === true ? pass("SONAR_TOKEN is valid") : failed("SONAR_TOKEN is not valid");
      }),
    },
    {
      name: "Fork workflows",
      mustPass: true,
      run: liveOnly(async () => {
        if (github === "") {
          return failed("GITHUB_TOKEN is not set, so the fork's workflows cannot be read");
        }
        const { workflows } = await requestJson<{ workflows: { name: string; state: string }[] }>(
          `${GITHUB_API}/repos/${config.fork}/actions/workflows?per_page=100`,
          { headers: ghHeaders },
          `GitHub: listing the workflows of ${config.fork}`,
          { fetch: deps.fetch },
        );
        const ours = workflows.find((w) => w.name === CI_WORKFLOW);
        const upstream = workflows.filter((w) => w.name !== CI_WORKFLOW && w.state === "active").map((w) => w.name);
        if (ours?.state !== "active") {
          return failed(`${CI_WORKFLOW} is ${ours === undefined ? "missing" : ours.state} on ${config.fork}`);
        }
        return upstream.length === 0 ? pass(`${CI_WORKFLOW} is active; upstream workflows are disabled`) : failed(`upstream workflows still active: ${upstream.join(", ")}`);
      }),
    },
    {
      name: "Backtest miner",
      mustPass: true,
      run: async () => {
        if (github === "") {
          return failed("GITHUB_TOKEN is not set, so the miner cannot be checked with it");
        }
        return checkMiner(config, { token: github, fetch: deps.fetch });
      },
    },
    {
      name: "Disk space",
      mustPass: true,
      run: async () => {
        const free = deps.freeBytes(".");
        return free >= MIN_FREE_BYTES ? pass(`${gib(free)} free`) : failed(`${gib(free)} free; a night needs at least ${gib(MIN_FREE_BYTES)}`);
      },
    },
    {
      name: "No other night",
      mustPass: true,
      run: async () => {
        const others = deps.otherNights();
        return others.length === 0 ? pass("no other night is running") : failed(`another night is running: pid ${others.map((p) => p.pid).join(", ")}`);
      },
    },
    { name: "Sleep", mustPass: false, run: async () => failed(sleepAdvice(config, deps)) },
  ];
}

/** The warning about sleep, with the commands that keep the machine awake. */
export function sleepAdvice(config: TargetConfig, deps: Pick<PreflightDeps, "onPath" | "isWsl">): string {
  const lines = ["the machine may sleep during the night and stop the crew."];
  if (deps.onPath("systemd-inhibit")) {
    lines.push(
      `  Run the night under systemd-inhibit: systemd-inhibit --what=sleep:idle:handle-lid-switch --why="Hindsight night" npm run night -- --target ${config.key} ${isLive(config) ? "--hours 7" : "--backtest"}`,
    );
  }
  if (deps.isWsl()) {
    lines.push(
      "  On WSL, Linux cannot stop Windows from sleeping: set the Windows power plan to never sleep while plugged in, for example in PowerShell:",
      "  powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0",
    );
  }
  if (lines.length === 1) {
    lines.push("  Turn off sleep and hibernation in the system's power settings for the night.");
  }
  return lines.join("\n");
}

/** Replaces every secret value from the environment in `text` with `***`. */
export function maskSecrets(text: string, env: NodeJS.ProcessEnv): string {
  const secrets = Object.entries(env)
    .filter(([name, value]) => /TOKEN|SECRET|PASSWORD|KEY/i.test(name) && value !== undefined && value.trim().length >= 4)
    .map(([, value]) => (value as string).trim())
    .sort((a, b) => b.length - a.length);
  return secrets.reduce((masked, secret) => masked.split(secret).join("***"), text);
}

function markOf(check: Check, result: CheckResult): string {
  if (result.skipped === true) {
    return "-";
  }
  if (result.warning === true) {
    return "!";
  }
  if (result.ok) {
    return "✓";
  }
  return check.mustPass ? "✗" : "!";
}

/** Runs the checks in order and prints one line each. Returns 1 when a must-pass check failed, else 0. */
export async function runPreflight(checks: readonly Check[], write: Writer, env: NodeJS.ProcessEnv): Promise<number> {
  let failures = 0;
  for (const check of checks) {
    let result: CheckResult;
    try {
      result = await check.run();
    } catch (error) {
      result = failed((error as Error).message);
    }
    write(`${markOf(check, result)} ${check.name}: ${maskSecrets(result.detail, env)}\n`);
    if (!result.ok && check.mustPass) {
      failures++;
    }
  }
  write(failures === 0 ? "Pre-flight passed.\n" : `Pre-flight failed: ${failures} check(s) must be fixed before the night.\n`);
  return failures === 0 ? 0 : 1;
}

/** `npm run preflight -- --target <owner>/<repo>`. Resolves to the exit code. */
export async function preflightMain(argv: readonly string[], deps: PreflightDeps = realPreflightDeps(), write: Writer = (t) => process.stdout.write(t)): Promise<number> {
  if (argv.length !== 2 || argv[0] !== "--target") {
    write(`error: expected exactly --target <owner>/<repo>\n${PREFLIGHT_USAGE}\n`);
    return 2;
  }
  let config: TargetConfig;
  try {
    config = getTarget(argv[1] as string);
  } catch (error) {
    write(`error: ${(error as Error).message}\n${PREFLIGHT_USAGE}\n`);
    return 2;
  }
  write(`Pre-flight for ${config.key}${isLive(config) ? "" : " (backtests only)"}\n`);
  return runPreflight(preflightChecks(config, deps), write, deps.env);
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  loadDotEnv();
  process.exitCode = await preflightMain(process.argv.slice(2));
}
