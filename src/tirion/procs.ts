import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export interface LeftoverProcess {
  pid: number;
  commandLine: string;
}

/**
 * Finds `tirion` processes whose command line holds `--session-id <id>`, by reading
 * `<procRoot>/<pid>/cmdline` (Linux). The current process is never returned.
 */
export function findLeftoverTirion(sessionId: string, procRoot = "/proc"): LeftoverProcess[] {
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return [];
  }
  const found: LeftoverProcess[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) {
      continue;
    }
    let argv: string[];
    try {
      argv = readFileSync(join(procRoot, entry, "cmdline"), "utf8").split("\0").filter((arg) => arg !== "");
    } catch {
      continue; // The process ended while we looked, or is not ours to read.
    }
    if (isTirionFor(argv, sessionId)) {
      found.push({ pid: Number(entry), commandLine: argv.join(" ") });
    }
  }
  return found;
}

// `tirion ...`, or an interpreter running a script called tirion (`node fake-tirion.mjs ...`).
function isTirionFor(argv: readonly string[], sessionId: string): boolean {
  const program = argv.slice(0, 2).some((arg) => basename(arg).includes("tirion"));
  const at = argv.indexOf("--session-id");
  return program && at !== -1 && argv[at + 1] === sessionId;
}

/** Kills each leftover Tirion of this session with SIGKILL. Returns the ones it killed. */
export function killLeftoverTirion(
  sessionId: string,
  log: (message: string) => void,
  procRoot = "/proc",
  kill: (pid: number) => void = (pid) => process.kill(pid, "SIGKILL"),
): LeftoverProcess[] {
  const killed: LeftoverProcess[] = [];
  for (const leftover of findLeftoverTirion(sessionId, procRoot)) {
    try {
      kill(leftover.pid);
      killed.push(leftover);
      log(`killed leftover tirion ${leftover.pid} of session ${sessionId}`);
    } catch (error) {
      log(`could not kill leftover tirion ${leftover.pid}: ${(error as Error).message}`);
    }
  }
  return killed;
}
