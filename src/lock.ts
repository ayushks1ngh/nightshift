import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { tellStopSignal, type StopSignal } from "./stop-signal.js";

/** The lock's file name, in the ledger's directory (D53). */
export const LOCK_FILE = "night.lock";

/** What a lock file holds. */
export interface LockInfo {
  pid: number;
  /** When the night took the lock (ISO). */
  startedAt: string;
  /** The night's command line. */
  command: string;
  host: string;
}

/** How to look at other processes; replaced in tests. */
export interface LockDeps {
  pid: number;
  now: () => Date;
  command: string;
  host: string;
  /** True when a process with this pid exists. */
  alive: (pid: number) => boolean;
  /** The process's command line, or undefined where it cannot be read (no `/proc`). */
  commandLine: (pid: number) => string[] | undefined;
}

export type LockResult =
  | { ok: true; lock: HeldLock; tookOver?: { pid: number; why: string } }
  | { ok: false; holder: LockInfo };

export interface HeldLock {
  path: string;
  info: LockInfo;
  /** Removes the lock file if it is still ours. Safe to call more than once. */
  release: () => void;
}

/** The lock for the ledger at `ledgerPath`: one per state directory. */
export const lockPathFor = (ledgerPath: string) => join(dirname(ledgerPath), LOCK_FILE);

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const readCommandLine = (pid: number): string[] | undefined => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
};

export const realLockDeps = (): LockDeps => ({
  pid: process.pid,
  now: () => new Date(),
  command: process.argv.join(" "),
  host: hostname(),
  alive: isAlive,
  commandLine: readCommandLine,
});

/** True for the night's own node process: an argument naming `night.ts` (tsx) or `night.js` (built). */
export const isNightCommand = (argv: readonly string[]) => argv.some((arg) => /(^|[/\\])night\.[jt]s$/.test(arg));

/** Why the holder of a lock is not a running night, or undefined when it is one. */
export function whyStale(holder: LockInfo | undefined, deps: Pick<LockDeps, "alive" | "commandLine">): string | undefined {
  if (holder === undefined) {
    return "unreadable lock file";
  }
  if (!deps.alive(holder.pid)) {
    return "not running";
  }
  const argv = deps.commandLine(holder.pid);
  // Without /proc, a live pid is taken as the night.
  return argv === undefined || isNightCommand(argv) ? undefined : "that pid is now another program";
}

function parseLock(text: string): LockInfo | undefined {
  try {
    const info = JSON.parse(text) as Partial<LockInfo>;
    return typeof info.pid === "number" && typeof info.startedAt === "string" ? (info as LockInfo) : undefined;
  } catch {
    return undefined;
  }
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Reads the lock file. An empty or half-written file may belong to a night that has just created it
 * and not yet written it, so it is read a few times before it counts as unreadable.
 */
function readLock(path: string): LockInfo | undefined | "gone" {
  for (let i = 0; i < 5; i++) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return "gone";
    }
    const info = parseLock(text);
    if (info !== undefined) {
      return info;
    }
    pause(50);
  }
  return undefined;
}

/** The running night that holds the lock at `path`, if one does. Only reads: takes and removes nothing. */
export function runningHolder(path: string, deps: Pick<LockDeps, "alive" | "commandLine"> = realLockDeps()): LockInfo | undefined {
  const holder = readLock(path);
  return typeof holder === "object" && whyStale(holder, deps) === undefined ? holder : undefined;
}

function create(path: string, info: LockInfo): boolean {
  let fd: number;
  try {
    fd = openSync(path, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return false;
    }
    throw new Error(`could not create the night lock ${path}: ${(error as Error).message}`, { cause: error });
  }
  try {
    writeSync(fd, `${JSON.stringify(info)}\n`);
  } finally {
    closeSync(fd);
  }
  return true;
}

function releaser(path: string, info: LockInfo): () => void {
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const now = readLock(path);
    if (typeof now === "object" && now.pid === info.pid && now.startedAt === info.startedAt) {
      unlinkSync(path);
    }
  };
}

/**
 * Takes the night lock at `path` with `O_EXCL`. A lock held by a running night is refused; a lock
 * whose pid is dead, or is no longer a night, is taken over. Two nights taking over the same stale
 * lock in the same instant could both win; the journal still keeps their effects single (D53).
 */
export function takeLock(path: string, deps: LockDeps = realLockDeps()): LockResult {
  mkdirSync(dirname(path), { recursive: true });
  const info: LockInfo = { pid: deps.pid, startedAt: deps.now().toISOString(), command: deps.command, host: deps.host };
  let tookOver: { pid: number; why: string } | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (create(path, info)) {
      return { ok: true, lock: { path, info, release: releaser(path, info) }, ...(tookOver === undefined ? {} : { tookOver }) };
    }
    const holder = readLock(path);
    if (holder === "gone") {
      continue;
    }
    const why = whyStale(holder, deps);
    if (why === undefined) {
      return { ok: false, holder: holder as LockInfo };
    }
    tookOver = { pid: holder?.pid ?? 0, why };
    try {
      unlinkSync(path);
    } catch {
      // Another night removed it first; try to create it again.
    }
  }
  throw new Error(`could not take the night lock ${path}: it keeps changing`);
}

/**
 * Releases the lock on normal exit, on `process.exit`, and on SIGINT and SIGTERM (then exits with
 * 128 + the signal number). On a signal the running night first records its stop (`onStopSignal`),
 * while it still holds the lock. Returns a function that releases the lock and removes the handlers.
 */
export function releaseOnExit(lock: HeldLock, proc: NodeJS.Process = process): () => void {
  const codes: Record<StopSignal, number> = { SIGINT: 130, SIGTERM: 143 };
  const onSignal = (name: NodeJS.Signals) => {
    // Registered below for these two signals only.
    const signal = name as StopSignal;
    tellStopSignal(signal);
    done();
    proc.exit(codes[signal]);
  };
  const done = () => {
    proc.off("exit", lock.release);
    proc.off("SIGINT", onSignal);
    proc.off("SIGTERM", onSignal);
    lock.release();
  };
  proc.on("exit", lock.release);
  proc.on("SIGINT", onSignal);
  proc.on("SIGTERM", onSignal);
  return done;
}
