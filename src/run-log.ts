import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { formatLine, type Clock, type Writer } from "./log.js";

/** Where run evidence goes by default, relative to the working directory. */
export const DEFAULT_RUNS_DIR = "runs";

export interface RunLogOptions {
  /** The folder that holds `<night id>/night-shift.log`. Tests pass a temp dir. */
  runsDir?: string;
  now?: Clock;
  /** Where the copy of each line goes; stdout by default. */
  write?: Writer;
}

/** Writes one line, scoped to a bug when `bugId` is given. */
export type RunLog = (message: string, bugId?: string) => void;

export function nightLogPath(nightId: string, runsDir: string = DEFAULT_RUNS_DIR): string {
  return join(runsDir, nightId, "night-shift.log");
}

/**
 * Opens the night's run log. Every line goes to stdout and is appended to
 * `<runsDir>/<night id>/night-shift.log` before the call returns, so a kill loses nothing written.
 */
export function openRunLog(nightId: string, options: RunLogOptions = {}): RunLog {
  const path = nightLogPath(nightId, options.runsDir);
  mkdirSync(join(path, ".."), { recursive: true });
  const write = options.write ?? ((text: string) => process.stdout.write(text));
  return (message, bugId) => {
    const line = `${formatLine(message, bugId, options.now)}\n`;
    appendFileSync(path, line);
    write(line);
  };
}
