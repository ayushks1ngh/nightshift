import { setTimeout as delay } from "node:timers/promises";
import { WORK_LANE_STATES, type BugState } from "./bug/states.js";
import {
  closeLedger,
  DEFAULT_LEDGER_PATH,
  deferBug,
  enqueueBugs,
  finishNight,
  getBug,
  getNote,
  keepDeadline,
  listBugs,
  loadCheckpoint,
  moveBug,
  openLedger,
  recordNightEvent,
  setNote,
  startOrResumeNight,
  unfinishedBugs,
  type Bug,
  type BugInput,
  type Ledger,
} from "./ledger/index.js";
import { inGateRound, resumeBug, runGateRound, type BugRunDeps, type StepFns } from "./omega/bug-workflow.js";
import { DEFAULT_JOURNAL_PATH, openJournal, type Journal } from "./omega/effects.js";
import { writeMorningReport } from "./report/report.js";
import { nightLogPath, openRunLog, type RunLog, type RunLogOptions } from "./run-log.js";
import type { Clock } from "./log.js";

/** How long the night waits between gate passes once the work lane is empty. */
export const GATE_POLL_MS = 30_000;
/** A night with a deadline starts no new work this long before it. */
export const STOP_BEFORE_MS = 20 * 60_000;
/** How often the night writes a heartbeat line, so the log has no long silent gaps. */
export const HEARTBEAT_MS = 10 * 60_000;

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

/**
 * Fills spare time once the live queue is empty (the backtest lane): one batch per call, starting a
 * bug only while `canStart()` is true. Returns false once it has nothing left to do.
 */
export type Fill = (context: GateContext, canStart: () => boolean) => Promise<boolean>;

/** Calls `fn` every `ms` until the returned function is called. */
export type Every = (ms: number, fn: () => void) => () => void;

const realEvery: Every = (ms, fn) => {
  const timer = setInterval(fn, ms);
  timer.unref();
  return () => clearInterval(timer);
};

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
  /**
   * When the night must end. Kept in the ledger the first time, so a restarted night keeps its
   * deadline. With a deadline, the night fills its time and stops new work `STOP_BEFORE_MS` before it.
   */
  deadline?: Date;
  /** What fills a night with a deadline once the live queue is empty: backtest batches. */
  fill?: Fill;
  /** The heartbeat timer; replaced in tests. */
  every?: Every;
  heartbeatMs?: number;
  stopBeforeMs?: number;
}

export interface NightSummary {
  nightId: string;
  baseSha: string;
  resumed: boolean;
  states: Record<string, BugState>;
  finished: boolean;
  /** The deadline in force (ISO), from the ledger. */
  deadline?: string;
  /** Where the morning report was written. */
  report: string;
}

/**
 * Runs one night: starts or resumes the night for the target, queues the bugs, then runs the work
 * lane one bug at a time: gate rounds first, then bugs that have a checkpoint, then the untouched
 * ones, then deferred bugs whose wait is over. After each bug, the gate lane gets one pass. A bug
 * that throws is stopped with the error as its reason (unless it was deferred), and the night goes
 * on. When the work lane is empty, the gate lane is polled until no PR is waiting and no bug is
 * deferred. Safe to kill at any moment and run again.
 *
 * With a deadline, the night fills its window: once the live queue is empty it keeps the gate lane
 * polling and runs `fill` (backtest batches), starts no new work `STOP_BEFORE_MS` before the
 * deadline, and ends then. A heartbeat line is logged every `HEARTBEAT_MS`. The morning report is
 * written whenever the night runner ends.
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
    recordNightEvent(ledger, night.id, resumed ? "resume" : "start");
    const added = enqueueBugs(ledger, night.id, options.bugs);
    log(`queued ${added} new bug(s)`);
    const deadline = keepDeadline(ledger, night.id, options.deadline);
    const cutoff = deadline === undefined ? undefined : Date.parse(deadline) - (options.stopBeforeMs ?? STOP_BEFORE_MS);
    if (deadline !== undefined) {
      const kept = resumed && options.deadline !== undefined && options.deadline.toISOString() !== deadline ? " (kept from the ledger)" : "";
      log(`deadline ${deadline}${kept}; no new work after ${new Date(cutoff as number).toISOString()}`);
    }

    const deps: BugRunDeps = { ledger, journal, nightId: night.id, steps: options.steps, log };
    const gatePass = async () => {
      try {
        await options.gate?.({ ledger, journal, nightId: night.id, log });
      } catch (error) {
        log(`gate pass failed: ${(error as Error).message}`);
      }
    };
    const canStart = () => cutoff === undefined || clock().getTime() < cutoff;
    const stopHeartbeat = (options.every ?? realEvery)(options.heartbeatMs ?? HEARTBEAT_MS, () => {
      const left = deadline === undefined ? "" : `; ${Math.max(0, Math.round((Date.parse(deadline) - clock().getTime()) / 60_000))} min to the deadline`;
      log(`heartbeat: ${describe(statesOf(ledger, night.id))}${left}`);
    });
    let filling = options.fill !== undefined && cutoff !== undefined;
    try {
      for (;;) {
        let ran = 0;
        for (const bug of workOrder(ledger, night.id, clock())) {
          if (!canStart()) {
            break;
          }
          await runOne(deps, bug);
          ran++;
          await gatePass();
        }
        if (!canStart()) {
          log(`less than ${Math.round((options.stopBeforeMs ?? STOP_BEFORE_MS) / 60_000)} min to the deadline: starting no new work`);
          break;
        }
        if (ran > 0) {
          continue;
        }
        const unfinished = unfinishedBugs(ledger, night.id);
        const waiting = options.gate === undefined ? [] : unfinished.filter((bug) => GATE_LANE_STATES.includes(bug.state));
        const deferred = unfinished.flatMap((bug) => (bug.deferredUntil === undefined ? [] : [Date.parse(bug.deferredUntil)]));
        if (filling) {
          filling = await (options.fill as Fill)({ ledger, journal, nightId: night.id, log }, canStart);
          await gatePass();
          if (filling) {
            continue;
          }
          log("nothing left to fill the night with");
        }
        // A night with a deadline lasts its window: idle, with heartbeats, until the cutoff.
        if (waiting.length === 0 && deferred.length === 0 && cutoff === undefined) {
          break;
        }
        const untilDeferred = deferred.length === 0 ? pollMs : Math.min(...deferred) - clock().getTime();
        const untilCutoff = cutoff === undefined ? pollMs : cutoff - clock().getTime();
        await sleep(Math.max(0, Math.min(pollMs, untilDeferred, untilCutoff)));
        if (waiting.length > 0) {
          await gatePass();
        }
      }
    } finally {
      stopHeartbeat();
    }

    const finished = unfinishedBugs(ledger, night.id).length === 0;
    if (finished) {
      finishNight(ledger, night.id);
    }
    const states = statesOf(ledger, night.id);
    log(`work lane idle; ${describe(states)}${finished ? "; night finished" : ""}`);
    recordNightEvent(ledger, night.id, "end");
    const report = writeMorningReport(ledger, night.id, options.log?.runsDir);
    log(`morning report: ${report}`);
    return { nightId: night.id, baseSha: night.baseSha, resumed, states, finished, ...(deadline === undefined ? {} : { deadline }), report };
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

const statesOf = (ledger: Ledger, nightId: string) => Object.fromEntries(listBugs(ledger, nightId).map((bug) => [bug.id, bug.state]));

/** Keeps when the bug's work first started, for the report's wall time. */
export function markStarted(ledger: Ledger, nightId: string, bugId: string): void {
  if (getNote<string>(ledger, nightId, bugId, "started_at") === undefined) {
    setNote(ledger, nightId, bugId, "started_at", ledger.now().toISOString());
  }
}

async function runOne(deps: BugRunDeps, bug: Bug): Promise<void> {
  markStarted(deps.ledger, deps.nightId, bug.id);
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
