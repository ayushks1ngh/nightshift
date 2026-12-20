import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, USAGE, type NightArgs } from "./args.js";
import { DEMO_BASE_SHA, demoBugs, demoSteps } from "./demo.js";
import { formatLine, log, type Clock, type Writer } from "./log.js";
import { runNight } from "./night-runner.js";

export const EXIT_OK = 0;
export const EXIT_BAD_ARGS = 2;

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
}

const stderr: Writer = (text) => {
  process.stderr.write(text);
};

/** Runs one night. Resolves to the process exit code instead of exiting. */
export async function main(argv: readonly string[], deps: MainDeps = {}): Promise<number> {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    const err = deps.err ?? stderr;
    err(`${formatLine(`error: ${parsed.error}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  if (parsed.args.demo !== undefined) {
    await runDemo(parsed.args, parsed.args.demo, deps);
    return EXIT_OK;
  }
  const options = { now: deps.now, write: deps.out };
  log(`night starting for ${parsed.args.target}`, options);
  log("nothing to do yet", options);
  return EXIT_OK;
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
