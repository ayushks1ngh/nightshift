// `npm run demo:plug`: the pull-the-plug test in one command, with no tokens, no Tirion and no network.
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { BugState } from "./bug/states.js";
import { countDemoPrs, countStepDone } from "./demo.js";
import { isEntryPoint } from "./entry.js";
import { closeLedger, currentNight, listBugs, loadCheckpoint, openLedger } from "./ledger/index.js";
import type { Writer } from "./log.js";
import { STEP_NAMES, type StepName } from "./omega/bug-workflow.js";
import { openJournal } from "./omega/effects.js";

export const PLUG_TARGET = "octocat/hello-world";
export const PLUG_BUGS = 3;
/** Each fake step takes this long: long enough to kill mid-step, short enough for a camera. */
export const PLUG_STEP_MS = 1000;
/** No wait for the night lasts longer than this. */
export const PLUG_WAIT_MS = 60_000;
/** The exit code of a refused second night (`EXIT_LOCKED` in night.ts). */
const LOCKED = 3;

/** One bug as the ledger and journal show it. */
export interface BugRecord {
  id: string;
  state: BugState;
  /** Steps in the bug's saved checkpoint: finished, so they must never run again. */
  done: StepName[];
  /** Finished runs of each step, from the journal. */
  runs: Record<StepName, number>;
  /** Fake PRs opened, from the journal. */
  prs: number;
}

export interface VerdictRow {
  bug: string;
  /** Steps that had finished when the plug was pulled. */
  doneBeforeKill: StepName[];
  /** Of those, the ones that did not finish exactly once in the end. */
  ranAgain: StepName[];
  prs: number;
  state: BugState | "missing";
  ok: boolean;
}

export interface Verdict {
  rows: VerdictRow[];
  ok: boolean;
}

/**
 * The verdict, from the ledger and journal before the restart and after it: for each bug, every step
 * finished before the kill finished exactly once, exactly one PR was opened, and the bug is at `pr_open`.
 */
export function verdict(beforeKill: readonly BugRecord[], end: readonly BugRecord[]): Verdict {
  const rows = beforeKill.map((before): VerdictRow => {
    const after = end.find((bug) => bug.id === before.id);
    const ranAgain = before.done.filter((step) => after?.runs[step] !== 1);
    const prs = after?.prs ?? 0;
    const state = after?.state ?? "missing";
    return { bug: before.id, doneBeforeKill: before.done, ranAgain, prs, state, ok: ranAgain.length === 0 && prs === 1 && state === "pr_open" };
  });
  return { rows, ok: rows.length > 0 && rows.every((row) => row.ok) && end.length === beforeKill.length };
}

const mark = (ok: boolean) => (ok ? "✓" : "✗");

/** The verdict as a short table and a last line saying PASS or FAIL. */
export function formatVerdict(result: Verdict): string {
  const head = ["bug", "finished before the kill", "ran once", "PRs", "state"];
  const body = result.rows.map((row) => [
    row.bug,
    row.doneBeforeKill.length === 0 ? "(none)" : row.doneBeforeKill.join(" "),
    row.ranAgain.length === 0 ? "✓" : `✗ ${row.ranAgain.join(" ")}`,
    `${row.prs} ${mark(row.prs === 1)}`,
    `${row.state} ${mark(row.state === "pr_open")}`,
  ]);
  const widths = head.map((title, i) => Math.max(title.length, ...body.map((cells) => (cells[i] as string).length)));
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i] as number)).join("  ").trimEnd();
  const summary = result.ok
    ? "PASS: nothing that finished before the kill ran again, one PR per bug, every bug at pr_open"
    : "FAIL: see the ✗ above";
  return [line(head), ...body.map(line), "", summary].join("\n");
}

/** Every bug of the night, from the ledger (state, checkpoint) and the journal (step runs, PRs). */
export async function readBugs(dir: string, nightId: string): Promise<BugRecord[]> {
  const ledger = openLedger(join(dir, "night.sqlite"));
  const journal = await openJournal(join(dir, "journal.sqlite"));
  try {
    const records: BugRecord[] = [];
    for (const bug of listBugs(ledger, nightId)) {
      const checkpoint = loadCheckpoint(ledger, nightId, bug.id) as { completedNodeIds?: string[] } | undefined;
      const done = STEP_NAMES.filter((step) => checkpoint?.completedNodeIds?.includes(step) === true);
      const runs = {} as Record<StepName, number>;
      for (const step of STEP_NAMES) {
        runs[step] = await countStepDone(journal, nightId, bug.id, step);
      }
      records.push({ id: bug.id, state: bug.state, done, runs, prs: await countDemoPrs(journal, nightId, bug.id) });
    }
    return records;
  } finally {
    journal.close();
    closeLedger(ledger);
  }
}

/** The running night in the demo's ledger. */
export function runningNightId(dir: string): string {
  const ledger = openLedger(join(dir, "night.sqlite"));
  try {
    const night = currentNight(ledger, PLUG_TARGET);
    if (night === undefined) {
      throw new Error(`no running night for ${PLUG_TARGET} in ${dir}`);
    }
    return night.id;
  } finally {
    closeLedger(ledger);
  }
}

interface Night {
  proc: ChildProcess;
  lines: string[];
  stderr: () => string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** Starts `npm run night` for the demo as a node child in its own process group, collecting its log lines. */
function startNight(dir: string, stepMs: number, cwd: string): Night {
  const args = ["--import", "tsx", "src/night.ts", "--target", PLUG_TARGET, "--demo", String(PLUG_BUGS), "--demo-dir", dir, "--demo-step-ms", String(stepMs)];
  const proc = spawn(process.execPath, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const lines: string[] = [];
  let partial = "";
  let stderr = "";
  proc.stdout?.on("data", (chunk: Buffer) => {
    const parts = (partial + chunk.toString()).split("\n");
    partial = parts.pop() ?? "";
    lines.push(...parts);
  });
  proc.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    proc.on("exit", (code, signal) => resolve({ code, signal })),
  );
  return { proc, lines, stderr: () => stderr, exited };
}

function killGroup(night: Night): void {
  if (night.proc.pid !== undefined && night.proc.exitCode === null && night.proc.signalCode === null) {
    try {
      process.kill(-night.proc.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

async function waitFor<T>(night: Night, what: string, check: () => T | undefined, ms = PLUG_WAIT_MS): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = check();
    if (found !== undefined) {
      return found;
    }
    if (night.proc.exitCode !== null || night.proc.signalCode !== null) {
      throw new Error(`the night exited (${night.proc.exitCode ?? night.proc.signalCode}) while waiting for ${what}\n${night.stderr()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    }
    await sleep(20);
  }
}

async function exitOf(night: Night, what: string, ms = PLUG_WAIT_MS) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([night.exited, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const LINE = /\[(demo-\d+)\] (.*)$/;

/** The bug's log messages so far, in order. */
const messages = (lines: readonly string[], bug: string) =>
  lines.flatMap((line) => {
    const match = LINE.exec(line);
    return match?.[1] === bug ? [match[2] as string] : [];
  });

/** The step bug 2 is in, once bug 1 has finished and bug 2 has finished a step and started the next. */
export function plugMoment(lines: readonly string[]): StepName | undefined {
  if (!messages(lines, "demo-1").some((m) => m.startsWith("workflow ended at"))) {
    return undefined;
  }
  const bug2 = messages(lines, "demo-2");
  const last = bug2.at(-1);
  const started = last === undefined ? undefined : /^(\w+) started$/.exec(last)?.[1];
  const finishedOne = bug2.some((m) => / done, now /.test(m));
  return finishedOne && started !== undefined && (STEP_NAMES as readonly string[]).includes(started) ? (started as StepName) : undefined;
}

export interface PlugDeps {
  /** The scratch state directory; `.omega/demo-plug/<timestamp>` by default. */
  dir?: string;
  stepMs?: number;
  /** Where `src/night.ts` is run from: the repository root. */
  cwd?: string;
  out?: Writer;
  now?: () => Date;
}

/**
 * Starts a demo night of 3 bugs in a fresh directory, checks a second start is refused by the lock,
 * kills the night's process group with SIGKILL while bug 2 is mid-step, starts it again, and judges
 * from the ledger and journal. Resolves to the exit code: 0 only when every check holds.
 */
export async function runDemoPlug(deps: PlugDeps = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const out = deps.out ?? ((text: string) => void process.stdout.write(text));
  const say = (text: string) => out(`${text}\n`);
  const dir = deps.dir ?? join(".omega", "demo-plug", now().toISOString().replace(/[:.]/g, "-"));
  const stepMs = deps.stepMs ?? PLUG_STEP_MS;
  const cwd = deps.cwd ?? process.cwd();
  const started: Night[] = [];
  const start = () => {
    const night = startNight(dir, stepMs, cwd);
    started.push(night);
    return night;
  };
  try {
    say(`demo:plug: a demo night with ${PLUG_BUGS} bugs, state in ${dir}`);
    const first = start();
    await waitFor(first, "the night to start", () => (messages(first.lines, "demo-1").length > 0 ? true : undefined));
    say(`night started (pid ${first.proc.pid}, in its own process group)`);

    const second = start();
    const refused = await exitOf(second, "the second start to exit");
    const lockOk = refused.code === LOCKED;
    say(`lock check: a second start ${lockOk ? `was refused with exit ${LOCKED} ✓` : `exited ${refused.code ?? refused.signal} ✗`}`);

    const step = await waitFor(first, "bug 2 to be mid-step after bug 1 finished", () => plugMoment(first.lines));
    await sleep(stepMs / 2);
    const during = plugMoment(first.lines) ?? step;
    killGroup(first);
    say(`pulled the plug at ${now().toISOString()} during demo-2 ${during}`);
    const killed = await exitOf(first, "the killed night to die");
    if (killed.signal !== "SIGKILL") {
      throw new Error(`the night ended with ${killed.code ?? killed.signal}, not SIGKILL`);
    }
    const nightId = runningNightId(dir);
    const beforeKill = await readBugs(dir, nightId);

    const again = start();
    const finished = await exitOf(again, "the restarted night to finish");
    const takeover = again.lines.find((line) => line.includes("took over a stale lock"));
    say(`started the same night again${takeover === undefined ? "" : `: ${takeover.replace(/^\S+ \[night\] /, "")}`}`);
    say(`night ${finished.code === 0 ? "finished (exit 0)" : `exited ${finished.code ?? finished.signal}\n${again.stderr()}`}`);

    const result = verdict(beforeKill, await readBugs(dir, nightId));
    say("");
    say(formatVerdict(result));
    return result.ok && lockOk && finished.code === 0 ? 0 : 1;
  } catch (error) {
    say(`FAIL: ${(error as Error).message}`);
    return 1;
  } finally {
    started.forEach(killGroup);
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exitCode = await runDemoPlug();
}
