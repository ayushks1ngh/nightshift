import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs, USAGE } from "./args.js";
import { formatLine, log, type Clock, type Writer } from "./log.js";

export const EXIT_OK = 0;
export const EXIT_BAD_ARGS = 2;

export interface MainDeps {
  now?: Clock;
  out?: Writer;
  err?: Writer;
}

const stderr: Writer = (text) => {
  process.stderr.write(text);
};

/** Runs one night. Returns the process exit code instead of exiting. */
export function main(argv: readonly string[], deps: MainDeps = {}): number {
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    const err = deps.err ?? stderr;
    err(`${formatLine(`error: ${parsed.error}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  const options = { now: deps.now, write: deps.out };
  log(`night starting for ${parsed.args.target}`, options);
  log("nothing to do yet", options);
  return EXIT_OK;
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
  process.exitCode = main(process.argv.slice(2));
}
