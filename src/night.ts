import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, USAGE, type NightArgs } from "./args.js";
import { DEMO_BASE_SHA, demoBugs, demoSteps } from "./demo.js";
import { bugCostMicros, closeLedger, currentNight, DEFAULT_LEDGER_PATH, listBugs, openLedger } from "./ledger/index.js";
import { formatLine, log, type Clock, type Writer } from "./log.js";
import { runNight } from "./night-runner.js";
import { fetchOpenBugs, takeBugs } from "./roles/dispatcher.js";
import { realSteps } from "./roles/steps.js";
import { openRunLog, type RunLogOptions } from "./run-log.js";
import { getTarget, type TargetConfig } from "./target/config.js";
import { ensureEnv } from "./target/env.js";
import { baseCommit, ensureClone } from "./target/git.js";

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_BAD_ARGS = 2;

/** Runs a real night for a known target. Replaced in tests. */
export type RealNight = (args: NightArgs, config: TargetConfig, log: RunLogOptions) => Promise<void>;

/** Demo state lives apart from real nights, so a demo never resumes or blocks a real one. */
export const DEMO_DIR = ".omega/demo";
export const DEMO_STEP_MS = 2000;

export interface MainDeps {
  now?: Clock;
  out?: Writer;
  err?: Writer;
  /** Where the demo keeps its ledger, journal and run log. */
  demoDir?: string;
  /** How long each fake demo step waits. */
  demoStepMs?: number;
  realNight?: RealNight;
}

const stderr: Writer = (text) => {
  process.stderr.write(text);
};

/** Runs one night. Resolves to the process exit code instead of exiting. */
export async function main(argv: readonly string[], deps: MainDeps = {}): Promise<number> {
  const err = deps.err ?? stderr;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    err(`${formatLine(`error: ${parsed.error}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  if (parsed.args.demo !== undefined) {
    await runDemo(parsed.args, parsed.args.demo, deps);
    return EXIT_OK;
  }
  let config: TargetConfig;
  try {
    config = getTarget(parsed.args.target);
  } catch (error) {
    err(`${formatLine(`error: ${(error as Error).message}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  const options = { now: deps.now, write: deps.out };
  log(`night starting for ${config.key}: bugs from ${config.upstream}, up to ${parsed.args.limit}`, options);
  try {
    await (deps.realNight ?? runRealNight)(parsed.args, config, options);
  } catch (error) {
    err(`${formatLine(`error: the night failed: ${(error as Error).message}`, undefined, deps.now)}\n`);
    return EXIT_FAILED;
  }
  return EXIT_OK;
}

/**
 * A real night: clone and fetch the fork, take the night's base (kept from the ledger when the night
 * resumes), build the environment, queue upstream's open bugs (new nights only), and run the work lane.
 */
export async function runRealNight(args: NightArgs, config: TargetConfig, logOptions: RunLogOptions): Promise<void> {
  const say = (message: string) => log(message, logOptions);
  const clone = await ensureClone(config);
  const existing = peekNight(config.key);
  const base = existing?.baseSha ?? (await baseCommit(clone));
  say(`${existing === undefined ? "new night at" : "resuming the night at"} base ${base}`);
  const env = await ensureEnv(config, clone, base, { log: say });
  // A resumed night keeps its queue: bugs reported during the night wait for the next one (D11).
  const bugs =
    existing === undefined
      ? takeBugs(await fetchOpenBugs(config, { token: process.env.GITHUB_TOKEN }), args.limit)
      : [];
  if (existing === undefined) {
    say(`read ${bugs.length} open bug(s) from ${config.upstream}`);
  }
  const summary = await runNight({ target: config.key, baseSha: base, bugs, steps: realSteps({ config, clone, env }), log: logOptions });
  logOutcomes(summary.nightId, logOptions);
}

function peekNight(target: string): { baseSha: string } | undefined {
  const ledger = openLedger(DEFAULT_LEDGER_PATH);
  try {
    return currentNight(ledger, target);
  } finally {
    closeLedger(ledger);
  }
}

/** One line per bug: its state, why it stopped, and what Tirion cost for it. */
export function logOutcomes(nightId: string, logOptions: RunLogOptions, ledgerPath = DEFAULT_LEDGER_PATH): void {
  const runLog = openRunLog(nightId, logOptions);
  const ledger = openLedger(ledgerPath);
  try {
    for (const bug of listBugs(ledger, nightId)) {
      const cost = (bugCostMicros(ledger, nightId, bug.id) / 1_000_000).toFixed(4);
      const why = bug.stopReason === undefined ? "" : `: ${bug.stopReason}`;
      runLog(`outcome ${bug.state}${why}; tirion cost est. $${cost}`, bug.id);
    }
  } finally {
    closeLedger(ledger);
  }
}

async function runDemo(args: NightArgs, n: number, deps: MainDeps): Promise<void> {
  const dir = deps.demoDir ?? DEMO_DIR;
  await runNight({
    target: args.target,
    baseSha: DEMO_BASE_SHA,
    bugs: demoBugs(n),
    steps: demoSteps(deps.demoStepMs ?? DEMO_STEP_MS),
    ledgerPath: join(dir, "night.sqlite"),
    journalPath: join(dir, "journal.sqlite"),
    log: { runsDir: join(dir, "runs"), now: deps.now, write: deps.out },
  });
}

/** True when `entry` (usually process.argv[1]) is this module's file. */
export function isEntryPoint(entry: string | undefined, moduleUrl: string): boolean {
  if (entry === undefined) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
