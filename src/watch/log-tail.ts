import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { STEP_NAMES, type StepName } from "../omega/bug-workflow.js";

/** One line of a night's run log. */
export interface LogLine {
  at: string;
  /** The bug id, or `night`. */
  scope: string;
  message: string;
}

/** How much of the log's end is read each time. */
export const TAIL_BYTES = 256 * 1024;

const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) \[([^\]]+)\] (.*)$/;

/** The log's last lines, oldest first; the rest of a message of several lines is left out. Undefined when there is no log. */
export function readLogTail(path: string, bytes = TAIL_BYTES): LogLine[] | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return undefined;
  }
  try {
    const { size } = fstatSync(fd);
    const from = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - from);
    const read = readSync(fd, buffer, 0, buffer.length, from);
    const lines = buffer.toString("utf8", 0, read).split("\n");
    // A read from the middle starts inside a line.
    return (from > 0 ? lines.slice(1) : lines).flatMap((line) => {
      const match = LINE.exec(line);
      return match === null ? [] : [{ at: match[1] as string, scope: match[2] as string, message: match[3] as string }];
    });
  } finally {
    closeSync(fd);
  }
}

/** A step the log says is in progress. */
export interface RunningStep {
  bugId: string;
  step: StepName;
  at: string;
}

const STARTED = new RegExp(`^(${STEP_NAMES.join("|")}) started$`);
const ENDED = new RegExp(`^(?:(?:${STEP_NAMES.join("|")}) (?:done, now |skipped$)|stopped at |stopping: |(?:workflow|gate round) ended at |outside error; |deferred until )`);
const NEW_PROCESS = /^(?:starting|resuming) (?:backtest )?night \S+ for /;

/**
 * The step in progress, from the log: the last `<step> started` line with no end after it. A quota
 * pause does not end it, since the step runs again after the pause. Returns `none` when the log shows
 * that no step is running, and undefined when it cannot tell.
 */
export function stepInLog(lines: readonly LogLine[]): RunningStep | "none" | undefined {
  let current: RunningStep | "none" | undefined;
  for (const { at, scope, message } of lines) {
    const step = STARTED.exec(message)?.[1] as StepName | undefined;
    if (step !== undefined) {
      current = { bugId: scope, step, at };
    } else if (scope === "night" ? NEW_PROCESS.test(message) : typeof current === "object" && current.bugId === scope && ENDED.test(message)) {
      current = "none";
    }
  }
  return current;
}

/** Whether the bug bank's rerun is going on; the night logs what it queued right after the rerun. Undefined when the log cannot tell. */
export function bankRerunInLog(lines: readonly LogLine[]): boolean | undefined {
  let running: boolean | undefined;
  for (const { message } of lines) {
    if (message.startsWith("bug bank: rerunning ")) {
      running = true;
    } else if (/^queued \d+ new bug/.test(message)) {
      running = false;
    }
  }
  return running;
}
