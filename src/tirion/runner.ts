import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from "@future-agi/omega-core";
import { tail } from "../target/exec.js";
import { killLeftoverTirion } from "./procs.js";
import { parseTirionResult, type TirionResultFile } from "./result.js";
import type { Schema } from "./schema-check.js";

/** Exit code: the model connection was lost; the same command is safe to run again. */
export const EXIT_CONNECTION_LOST = 75;
/** Exit code: SIGTERM, or Tirion's own `--timeout` expired. */
export const EXIT_TERMINATED = 143;
/** Extra time Omega gives Tirion beyond its own `--timeout`, so Tirion stops itself first. */
export const OMEGA_GRACE_SEC = 60;

/** The only variables Tirion gets. Never a GitHub or SonarQube token. */
export const PASSED_ENV = ["HOME", "PATH", "LANG"] as const;

export interface TirionRunOptions {
  /** The workspace Tirion works in (a bug's worktree). */
  cwd: string;
  sessionId: string;
  prompt: string;
  schemaPath: string;
  timeoutSec: number;
  log: (message: string) => void;
  /** Called after every launch that wrote a result file, including one that is retried. */
  onLaunch?: (launch: TirionResultFile) => void;
  /** The program to run; `tirion` by default. Tests point it at a fake. */
  command?: string;
  /** Arguments before Tirion's own, such as the fake's script path. */
  prefixArgs?: readonly string[];
  /** Where leftover processes are looked for. */
  procRoot?: string;
  /** The environment the passed variables are read from; `process.env` by default. */
  hostEnv?: NodeJS.ProcessEnv;
}

export interface TirionAnswer<T> {
  answer: T;
  sessionId: string;
  exitClassification: string;
  costUsdMicros: number;
  permissionDecisions: number;
  /** How many times Tirion was launched (2 after a lost connection). */
  launches: number;
}

/** Tirion's command line, without the program. */
export function tirionArgs(sessionId: string, schemaPath: string, resultFile: string, timeoutSec: number): string[] {
  return [
    "--prompt",
    "-",
    "--session-id",
    sessionId,
    "--resume-existing",
    "--in-process",
    "--output-schema",
    `@${schemaPath}`,
    "--format",
    "result-json",
    "--result-file",
    resultFile,
    "--prompt-permission-mode",
    "allow-and-record",
    "--timeout",
    String(timeoutSec),
    "-q",
  ];
}

/** `HOME`, `PATH` and `LANG` from the host, and nothing else. */
export function tirionEnv(hostEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ENV) {
    const value = hostEnv[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  return env;
}

interface Launch {
  exitCode: number;
  timedOut: boolean;
  stderr: string;
  result?: TirionResultFile;
}

async function launchOnce(options: TirionRunOptions, schema: Schema): Promise<Launch> {
  killLeftoverTirion(options.sessionId, options.log, options.procRoot);
  const temp = mkdtempSync(join(tmpdir(), "hs-tirion-"));
  const resultFile = join(temp, "result.json");
  const timeoutMs = (options.timeoutSec + OMEGA_GRACE_SEC) * 1000;
  const profile = createShellSubagentProfile({
    id: "hindsight-tirion",
    name: "Tirion",
    runtime: "code-agent",
    command: options.command ?? "tirion",
    args: [...(options.prefixArgs ?? []), ...tirionArgs(options.sessionId, options.schemaPath, resultFile, options.timeoutSec)],
    cwd: options.cwd,
    env: tirionEnv(options.hostEnv),
    timeoutMs,
  });
  const sandbox = new LocalSandbox({ mode: "local", root: options.cwd, inheritEnv: false });
  try {
    const run = await new CommandSubagentRunner({ defaultTimeoutMs: timeoutMs }).run({
      task: `Tirion session ${options.sessionId}`,
      profile,
      sandbox,
      stdin: options.prompt,
      timeoutMs,
      cwd: options.cwd,
    });
    const launch: Launch = { exitCode: run.exitCode, timedOut: run.timedOut, stderr: run.stderr };
    if (existsSync(resultFile)) {
      launch.result = parseTirionResult(readFileSync(resultFile, "utf8"), schema);
      options.onLaunch?.(launch.result);
    }
    return launch;
  } finally {
    await sandbox.dispose();
    rmSync(temp, { recursive: true, force: true });
  }
}

function failure(options: TirionRunOptions, launch: Launch): Error {
  const result = launch.result;
  const why = launch.timedOut
    ? `did not finish within ${options.timeoutSec + OMEGA_GRACE_SEC} s`
    : `exited ${launch.exitCode}${result === undefined ? " without a result file" : ` (${result.exitClassification})`}`;
  const detail = result?.error ?? result?.answerError ?? tail(launch.stderr, 3);
  return new Error(`tirion session ${options.sessionId} ${why}${detail ? `: ${detail}` : ""}`);
}

/**
 * Runs one Tirion turn in `cwd` through Omega's `CommandSubagentRunner`, in a `LocalSandbox` that
 * passes on only `HOME`, `PATH` and `LANG`. Returns the schema-checked answer. A lost connection
 * (exit 75) is retried once with the same session; any other failure throws, naming the session
 * and exit code.
 */
export async function runTirion<T>(options: TirionRunOptions): Promise<TirionAnswer<T>> {
  const schema = JSON.parse(readFileSync(options.schemaPath, "utf8")) as Schema;
  let launch = await launchOnce(options, schema);
  let launches = 1;
  if (launch.exitCode === EXIT_CONNECTION_LOST && !launch.timedOut) {
    options.log(`tirion session ${options.sessionId} lost its model connection (exit 75); retrying once`);
    launch = await launchOnce(options, schema);
    launches = 2;
  }
  const result = launch.result;
  if (launch.exitCode !== 0 || launch.timedOut || result === undefined || result.structuredOutput === undefined) {
    throw failure(options, launch);
  }
  return {
    answer: result.structuredOutput as T,
    sessionId: options.sessionId,
    exitClassification: result.exitClassification,
    costUsdMicros: result.costUsdMicros,
    permissionDecisions: result.permissionDecisions,
    launches,
  };
}
