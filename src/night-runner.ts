import { setTimeout as delay } from "node:timers/promises";
import { WORK_LANE_STATES, type BugState } from "./bug/states.js";
import {
  closeLedger,
  DEFAULT_LEDGER_PATH,
  deferBug,
  enqueueBugs,
  finishNight,
  getBug,
  listBugs,
  loadCheckpoint,
  moveBug,
  openLedger,
  startOrResumeNight,
  unfinishedBugs,
  type Bug,
  type BugInput,
  type Ledger,
} from "./ledger/index.js";
import { inGateRound, resumeBug, runGateRound, type BugRunDeps, type StepFns } from "./omega/bug-workflow.js";
import { DEFAULT_JOURNAL_PATH, openJournal, type Journal } from "./omega/effects.js";
import { nightLogPath, openRunLog, type RunLog, type RunLogOptions } from "./run-log.js";
import type { Clock } from "./log.js";

/** How long the night waits between gate passes once the work lane is empty. */
export const GATE_POLL_MS = 30_000;

/** States the gate lane watches. */
export const GATE_LANE_STATES: readonly BugState[] = ["pr_open", "gate_passed"];

export interface GateContext {
  ledger: Ledger;
  journal: Journal;
  nightId: string;
  log: RunLog;
}

/** One non-blocking look at every bug in the gate lane. */
export type GatePass = (context: GateContext) => Promise<void>;

export interface NightOptions {
  target: string;
  baseSha: string;
  bugs: readonly BugInput[];
  steps: StepFns;
  ledgerPath?: string;
  journalPath?: string;
  log?: RunLogOptions;
  now?: Clock;
  /** The gate lane; without it, bugs stay at `pr_open` and the night ends when the work lane is empty. */
  gate?: GatePass;
  /** The wait between gate passes once the work lane is empty; `GATE_POLL_MS` by default. */
  pollMs?: number;
  /** Waits `ms`; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

export interface NightSummary {
  nightId: string;
  baseSha: string;
  resumed: boolean;
  states: Record<string, BugState>;
  finished: boolean;
}

/**
 * Runs one night: starts or resumes the night for the target, queues the bugs, then runs the work
 * lane one bug at a time: gate rounds first, then bugs that have a checkpoint, then the untouched
 * ones, then deferred bugs whose wait is over. After each bug, the gate lane gets one pass. A bug
 * that throws is stopped with the error as its reason (unless it was deferred), and the night goes
 * on. When the work lane is empty, the gate lane is polled until no PR is waiting and no bug is
 * deferred. Safe to kill at any moment and run again.
 */
export async function runNight(options: NightOptions): Promise<NightSummary> {
  const now = options.now ?? options.log?.now;
  const clock = now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  const pollMs = options.pollMs ?? GATE_POLL_MS;
  const ledger = openLedger(options.ledgerPath ?? DEFAULT_LEDGER_PATH, { now });
  const journal = await openJournal(options.journalPath ?? DEFAULT_JOURNAL_PATH);
  try {
    const { night, resumed } = startOrResumeNight(ledger, options.target, options.baseSha);
    const log = openRunLog(night.id, { now, ...options.log });
    log(`${resumed ? "resuming" : "starting"} night ${night.id} for ${night.target} at base ${night.baseSha}`);
    log(`log file: ${nightLogPath(night.id, options.log?.runsDir)}`);
    if (resumed && night.baseSha !== options.baseSha) {
      log(`keeping the night's base ${night.baseSha}; ignoring ${options.baseSha}`);
    }
    const added = enqueueBugs(ledger, night.id, options.bugs);
    log(`queued ${added} new bug(s)`);

    const deps: BugRunDeps = { ledger, journal, nightId: night.id, steps: options.steps, log };
    const gatePass = async () => {
      try {
        await options.gate?.({ ledger, journal, nightId: night.id, log });
      } catch (error) {
        log(`gate pass failed: ${(error as Error).message}`);
      }
    };
    for (;;) {
      const work = workOrder(ledger, night.id, clock());
      for (const bug of work) {
        await runOne(deps, bug);
        await gatePass();
      }
      if (work.length > 0) {
        continue;
      }
      const unfinished = unfinishedBugs(ledger, night.id);
      const waiting = options.gate === undefined ? [] : unfinished.filter((bug) => GATE_LANE_STATES.includes(bug.state));
      const deferred = unfinished.flatMap((bug) => (bug.deferredUntil === undefined ? [] : [Date.parse(bug.deferredUntil)]));
      if (waiting.length === 0 && deferred.length === 0) {
        break;
      }
      const untilDeferred = deferred.length === 0 ? pollMs : Math.min(...deferred) - clock().getTime();
      await sleep(Math.max(0, Math.min(pollMs, untilDeferred)));
      if (waiting.length > 0) {
        await gatePass();
      }
    }

    const finished = unfinishedBugs(ledger, night.id).length === 0;
    if (finished) {
      finishNight(ledger, night.id);
    }
    const states = Object.fromEntries(listBugs(ledger, night.id).map((bug) => [bug.id, bug.state]));
    log(`work lane idle; ${describe(states)}${finished ? "; night finished" : ""}`);
    return { nightId: night.id, baseSha: night.baseSha, resumed, states, finished };
  } finally {
    journal.close();
    closeLedger(ledger);
  }
}

/**
 * The work lane's order: gate rounds (a failed gate is high priority), bugs with a checkpoint (they
 * were interrupted), the untouched ones, and last the deferred bugs whose wait is over; each group
 * in queue order. Deferred bugs still waiting are left out.
 */
function workOrder(ledger: Ledger, nightId: string, now: Date): Bug[] {
  const work = unfinishedBugs(ledger, nightId).filter(
    (bug) => WORK_LANE_STATES.includes(bug.state) || bug.state === "gate_failed",
  );
  const due = work.filter((bug) => bug.deferredUntil === undefined || Date.parse(bug.deferredUntil) <= now.getTime());
  const deferred = due.filter((bug) => bug.deferredUntil !== undefined);
  const rest = due.filter((bug) => bug.deferredUntil === undefined);
  const rounds = rest.filter((bug) => inGateRound(bug));
  const started = rest.filter((bug) => !rounds.includes(bug) && loadCheckpoint(ledger, nightId, bug.id) !== undefined);
  const untouched = rest.filter((bug) => !rounds.includes(bug) && !started.includes(bug));
  return [...rounds, ...started, ...untouched, ...deferred];
}

async function runOne(deps: BugRunDeps, bug: Bug): Promise<void> {
  if (bug.deferredUntil !== undefined) {
    deps.log("retrying after a deferral", bug.id);
    deferBug(deps.ledger, deps.nightId, bug.id, undefined);
  }
  try {
    const state = inGateRound(bug) ? await runGateRound(deps, bug) : await resumeBug(deps, bug);
    deps.log(`${inGateRound(bug) ? "gate round" : "workflow"} ended at ${state}`, bug.id);
    // A bug that is still where it was would be picked up again forever.
    if (state === bug.state && WORK_LANE_STATES.includes(state)) {
      moveBug(deps.ledger, deps.nightId, bug.id, "stopped", `error: the work lane made no progress at ${state}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const now = getBug(deps.ledger, deps.nightId, bug.id);
    if (now?.deferredUntil !== undefined && now.state !== "stopped") {
      deps.log(`deferred until ${now.deferredUntil}, staying ${now.state}: ${message}`, bug.id);
      return;
    }
    const reason = `error: ${message}`;
    deps.log(`stopping: ${reason}`, bug.id);
    if (now?.state !== "stopped") {
      moveBug(deps.ledger, deps.nightId, bug.id, "stopped", reason);
    }
  }
}

function describe(states: Record<string, BugState>): string {
  const counts = new Map<BugState, number>();
  for (const state of Object.values(states)) {
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return [...counts].map(([state, n]) => `${n} ${state}`).join(", ") || "no bugs";
}
