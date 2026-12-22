// `npm run watch`: a read-only live view of the night for a terminal.
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { isEntryPoint } from "../entry.js";
import { closeLedger, DEFAULT_LEDGER_PATH, openLedgerReadOnly } from "../ledger/index.js";
import { formatLine, type Clock, type Writer } from "../log.js";
import { renderFrame, renderNotice, type FrameSize } from "./frame.js";
import { takeSnapshot, type SnapshotDeps } from "./snapshot.js";

export const WATCH_USAGE = "usage: npm run watch -- [--night <night id>] [--ledger <path>] [--once]";
/** How often the view is redrawn. */
export const REDRAW_MS = 1000;
/** The width when the output is not a terminal. */
export const DEFAULT_WIDTH = 80;

const EXIT_OK = 0;
/** `--once` had no night to show: no ledger, an empty one, or one that could not be read. */
const EXIT_NOTHING = 1;
const EXIT_BAD_ARGS = 2;

export interface WatchArgs {
  night?: string;
  ledger?: string;
  once: boolean;
}

/** Parses the flags, or returns why they are wrong. */
export function parseWatchArgs(argv: readonly string[]): WatchArgs | string {
  const args: WatchArgs = { once: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    if (flag === "--once") {
      args.once = true;
      continue;
    }
    if (flag !== "--night" && flag !== "--ledger") {
      return `unknown argument "${flag}"`;
    }
    const key = flag === "--night" ? "night" : "ledger";
    const value = argv[++i];
    if (value === undefined || value === "" || value.startsWith("--")) {
      return `${flag} needs ${key === "night" ? "a night id" : "a path to a ledger file"}`;
    }
    if (args[key] !== undefined) {
      return `${flag} was given more than once`;
    }
    args[key] = value;
  }
  return args;
}

/** The terminal the view draws on. */
export interface Screen {
  write: Writer;
  isTTY: boolean;
  columns?: number;
  rows?: number;
}

export interface WatchDeps extends SnapshotDeps {
  now?: Clock;
  /** Asked again for every frame, so a resized terminal is followed. */
  screen?: () => Screen;
  err?: Writer;
  env?: NodeJS.ProcessEnv;
  ledgerPath?: string;
  redrawMs?: number;
  /** Where SIGINT and SIGTERM arrive; replaced in tests. */
  signals?: Pick<NodeJS.EventEmitter, "on" | "off">;
}

const stdoutScreen = (): Screen => ({
  write: (text) => void process.stdout.write(text),
  isTTY: process.stdout.isTTY === true,
  columns: process.stdout.columns,
  rows: process.stdout.rows,
});

interface Drawn {
  lines: string[];
  /** `unknown`: the ledger has nights, but not the one asked for. */
  found: "night" | "nothing" | "unknown";
}

/** One frame. The ledger is opened for this frame only, so one that appears or is replaced later is picked up. */
function draw(args: WatchArgs, path: string, size: FrameSize, deps: WatchDeps): Drawn {
  const nothing = (message: string): Drawn => ({ lines: renderNotice(message, size), found: "nothing" });
  if (!existsSync(path)) {
    return nothing(`No ledger at ${path} yet; it appears when a night starts: npm run night`);
  }
  try {
    const ledger = openLedgerReadOnly(path, { now: deps.now });
    try {
      const snapshot = takeSnapshot(ledger, args.night, deps);
      if (snapshot !== "no night") {
        return { lines: renderFrame(snapshot, size), found: "night" };
      }
      return args.night === undefined
        ? nothing(`No night in ${path} yet; a night first clones, builds its environment and runs the suite`)
        : { lines: [], found: "unknown" };
    } finally {
      closeLedger(ledger);
    }
  } catch (error) {
    return nothing(`Could not read ${path}; ${(error as Error).message}`);
  }
}

const ENTER = "\x1b[?1049h\x1b[?25l";
const LEAVE = "\x1b[?25h\x1b[?1049l";

/** Draws over the last frame without clearing first, so the view does not flicker. */
const overwrite = (lines: readonly string[]) => `\x1b[H${lines.map((text) => `${text}\x1b[K`).join("\r\n")}\x1b[J`;

/**
 * `npm run watch`: draws the night every `REDRAW_MS` until Ctrl-C. With `--once`, or when the output is
 * not a terminal, it prints one frame and ends. It opens the ledger read-only and never takes the night
 * lock. Resolves to the exit code.
 */
export async function watchMain(argv: readonly string[], deps: WatchDeps = {}): Promise<number> {
  const err = deps.err ?? ((text: string) => void process.stderr.write(text));
  const badArgs = (why: string) => {
    err(`${formatLine(`error: ${why}`, undefined, deps.now)}\n${WATCH_USAGE}\n`);
    return EXIT_BAD_ARGS;
  };
  const args = parseWatchArgs(argv);
  if (typeof args === "string") {
    return badArgs(args);
  }
  const path = args.ledger ?? deps.ledgerPath ?? DEFAULT_LEDGER_PATH;
  const screen = deps.screen ?? stdoutScreen;
  const colour = (to: Screen) => to.isTTY && !(deps.env ?? process.env).NO_COLOR;
  const unknown = `night ${args.night} is not in ${path}`;
  const first = screen();

  if (args.once || !first.isTTY) {
    const { lines, found } = draw(args, path, { width: first.columns || DEFAULT_WIDTH, colour: colour(first) }, deps);
    if (found === "unknown") {
      return badArgs(unknown);
    }
    first.write(`${lines.join("\n")}\n`);
    return found === "night" ? EXIT_OK : EXIT_NOTHING;
  }

  const stop = new AbortController();
  const onSignal = () => stop.abort();
  const signals = deps.signals ?? process;
  signals.on("SIGINT", onSignal);
  signals.on("SIGTERM", onSignal);
  first.write(ENTER);
  let missing = false;
  try {
    while (!stop.signal.aborted && !missing) {
      const to = screen();
      const { lines, found } = draw(args, path, { width: to.columns || DEFAULT_WIDTH, height: to.rows || undefined, colour: colour(to) }, deps);
      missing = found === "unknown";
      if (!missing) {
        to.write(overwrite(lines));
        await delay(deps.redrawMs ?? REDRAW_MS, undefined, { signal: stop.signal }).catch(() => undefined);
      }
    }
  } finally {
    first.write(LEAVE);
    signals.off("SIGINT", onSignal);
    signals.off("SIGTERM", onSignal);
  }
  return missing ? badArgs(unknown) : EXIT_OK;
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exitCode = await watchMain(process.argv.slice(2));
}
