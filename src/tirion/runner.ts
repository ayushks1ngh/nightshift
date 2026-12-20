import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from "@future-agi/omega-core";
import { tail } from "../target/exec.js";
import { type AnswerMode, fencedInstruction, repairPrompt } from "./fenced.js";
import { killLeftoverTirion } from "./procs.js";
import { quotaError } from "./quota.js";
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
  /**
   * How the typed answer comes back; `fenced` by default, since Tirion on the `claude_code` provider
   * does not support `--output-schema` (D25).
   */
  answerMode?: AnswerMode;
  timeoutSec: number;
  log: (message: string) => void;
  /** Called after every launch that wrote a result file, including one that is retried. */
  onLaunch?: (launch: TirionResultFile) => void;
  /**
   * Accept a schema-valid answer from a run that exited non-zero as `incomplete` (D27). Only for
   * steps whose answer the Verifier checks by running code (reproduce, fix), never for triage.
   */
  acceptIncomplete?: boolean;
  /** The program to run; `tirion` by default. Tests point it at a fake. */
  command?: string;
  /** Arguments before Tirion's own, such as the fake's script path. */
  prefixArgs?: readonly string[];
  /** Where leftover processes are looked for. */
  procRoot?: string;
  /** The environment the passed variables are read from; `process.env` by default. */
  hostEnv?: NodeJS.ProcessEnv;
  /** The clock a `resets in …` quota message is counted from; the system clock by default. */
  now?: () => Date;
}

export interface TirionAnswer<T> {
  answer: T;
  sessionId: string;
  exitClassification: string;
  costUsdMicros: number;
  permissionDecisions: number;
  /** How many times Tirion was launched (more than 1 after a lost connection or a repair turn). */
  launches: number;
  /** True when the answer came from a run Tirion ended as `incomplete` (see `acceptIncomplete`). */
  incomplete?: true;
}

/** Tirion's classification for a run its completion check judged unfinished. */
export const INCOMPLETE = "incomplete";

/** Tirion's command line, without the program. `--output-schema` only when `schemaPath` is given. */
export function tirionArgs(
  sessionId: string,
  schemaPath: string | undefined,
  resultFile: string,
  timeoutSec: number,
): string[] {
  return [
    "--prompt",
    "-",
    "--session-id",
    sessionId,
    "--resume-existing",
    "--in-process",
    ...(schemaPath === undefined ? [] : ["--output-schema", `@${schemaPath}`]),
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

async function launchOnce(options: TirionRunOptions, mode: AnswerMode, schema: Schema, prompt: string): Promise<Launch> {
  killLeftoverTirion(options.sessionId, options.log, options.procRoot);
  const temp = mkdtempSync(join(tmpdir(), "hs-tirion-"));
  const resultFile = join(temp, "result.json");
  const timeoutMs = (options.timeoutSec + OMEGA_GRACE_SEC) * 1000;
  const profile = createShellSubagentProfile({
    id: "hindsight-tirion",
    name: "Tirion",
    runtime: "code-agent",
    command: options.command ?? "tirion",
    args: [
      ...(options.prefixArgs ?? []),
      ...tirionArgs(options.sessionId, mode === "native" ? options.schemaPath : undefined, resultFile, options.timeoutSec),
    ],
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
      stdin: prompt,
      timeoutMs,
      cwd: options.cwd,
    });
    const launch: Launch = { exitCode: run.exitCode, timedOut: run.timedOut, stderr: run.stderr };
    if (existsSync(resultFile)) {
      launch.result = parseTirionResult(readFileSync(resultFile, "utf8"), schema, mode);
      options.onLaunch?.(launch.result);
    }
    throwOnQuota(options, launch);
    return launch;
  } finally {
    await sandbox.dispose();
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * A run that did not end well and whose result says the model quota is used up throws
 * `QuotaExhaustedError`, so the night pauses instead of failing the bug. A run that exited 0 keeps
 * its answer.
 */
function throwOnQuota(options: TirionRunOptions, launch: Launch): void {
  const result = launch.result;
  if (result === undefined || (launch.exitCode === 0 && !launch.timedOut)) {
    return;
  }
  const quota = quotaError(options.sessionId, result.error, result.quota, (options.now ?? (() => new Date()))());
  if (quota !== undefined) {
    options.log(quota.message);
    throw quota;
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

/** One turn: a launch, and one more with the same session and prompt after a lost connection. */
async function turn(options: TirionRunOptions, mode: AnswerMode, schema: Schema, prompt: string) {
  const launch = await launchOnce(options, mode, schema, prompt);
  if (launch.exitCode !== EXIT_CONNECTION_LOST || launch.timedOut) {
    return { launch, launches: 1 };
  }
  options.log(`tirion session ${options.sessionId} lost its model connection (exit 75); retrying once`);
  return { launch: await launchOnce(options, mode, schema, prompt), launches: 2 };
}

const finished = (launch: Launch) => launch.exitCode === 0 && !launch.timedOut && launch.result !== undefined;

/** A non-zero `incomplete` exit that still left a schema-valid answer. */
const usableIncomplete = (launch: Launch) =>
  launch.exitCode !== 0 &&
  !launch.timedOut &&
  launch.result?.exitClassification === INCOMPLETE &&
  launch.result.answer !== undefined;

/**
 * Runs one Tirion turn in `cwd` through Omega's `CommandSubagentRunner`, in a `LocalSandbox` that
 * passes on only `HOME`, `PATH` and `LANG`. Returns the schema-checked answer. A lost connection
 * (exit 75) is retried once with the same session; any other failure throws, naming the session
 * and exit code. In `fenced` mode an unusable answer gets one repair turn in the same session,
 * quoting the exact error; if that answer is unusable too, it throws with the session and error.
 * With `acceptIncomplete`, a run that exits non-zero as `incomplete` but whose answer validates is
 * returned, marked `incomplete: true`, and logged. A run stopped by the model quota throws
 * `QuotaExhaustedError` with the reset time (`src/tirion/quota.ts`).
 */
export async function runTirion<T>(options: TirionRunOptions): Promise<TirionAnswer<T>> {
  const schema = JSON.parse(readFileSync(options.schemaPath, "utf8")) as Schema;
  const mode = options.answerMode ?? "fenced";
  const prompt = mode === "fenced" ? `${options.prompt}\n${fencedInstruction(schema)}` : options.prompt;
  let { launch, launches } = await turn(options, mode, schema, prompt);
  const firstError = launch.result?.answerError;
  if (mode === "fenced" && finished(launch) && firstError !== undefined) {
    options.log(`tirion session ${options.sessionId} gave no usable answer (${firstError}); asking once for a repair`);
    const repair = await turn(options, mode, schema, repairPrompt(firstError));
    launch = repair.launch;
    launches += repair.launches;
    const repairError = launch.result?.answerError;
    if (finished(launch) && repairError !== undefined) {
      throw new Error(`tirion session ${options.sessionId} gave no usable answer after a repair turn: ${repairError}`);
    }
  }
  const result = launch.result;
  const incomplete = options.acceptIncomplete === true && usableIncomplete(launch);
  if ((!finished(launch) && !incomplete) || result === undefined || result.answer === undefined) {
    throw failure(options, launch);
  }
  if (incomplete) {
    options.log(
      `tirion session ${options.sessionId} exited ${launch.exitCode} (${INCOMPLETE}) but gave an answer that matches ` +
        "the schema; using it, since the Verifier checks it by running code",
    );
  }
  return {
    answer: result.answer as T,
    sessionId: options.sessionId,
    exitClassification: result.exitClassification,
    costUsdMicros: result.costUsdMicros,
    permissionDecisions: result.permissionDecisions,
    launches,
    ...(incomplete ? { incomplete: true as const } : {}),
  };
}
