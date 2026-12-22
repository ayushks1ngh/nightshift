import { setTimeout as delay } from "node:timers/promises";
import { WORK_LANE_STATES, type BugState } from "./bug/states.js";
import {
  closeLedger,
  countOutsideErrors,
  DEFAULT_LEDGER_PATH,
  deferBug,
  earlierBugsIn,
  endQuotaPause,
  enqueueBugs,
  finishNight,
  getBug,
  getNote,
  keepDeadline,
  listBugs,
  loadCheckpoint,
  moveBug,
  openLedger,
  openQuotaPause,
  recordCarriedOver,
  recordNightEvent,
  recordOutsideError,
  recordQuotaPause,
  setNote,
  startOrResumeNight,
  unfinishedBugs,
  type Bug,
  type BugInput,
  type Ledger,
  type QuotaPause,
} from "./ledger/index.js";
import { onRetry, outsideError } from "./net/retry.js";
import { inGateRound, resumeBug, runGateRound, type BugRunDeps, type StepFns } from "./omega/bug-workflow.js";
import { DEFAULT_JOURNAL_PATH, openJournal, type Journal } from "./omega/effects.js";
import { writeMorningReport } from "./report/report.js";
import type { HistoryDecision } from "./roles/history.js";
import { nightLogPath, openRunLog, type RunLog, type RunLogOptions } from "./run-log.js";
import { localTime, type Clock } from "./log.js";
import { onStopSignal } from "./stop-signal.js";
import { QuotaExhaustedError } from "./tirion/quota.js";

/** How long the night waits between gate passes once the work lane is empty. */
export const GATE_POLL_MS = 30_000;
/** A night with a deadline starts no new work this long before it. */
export const STOP_BEFORE_MS = 20 * 60_000;
/** How often the night writes a heartbeat line, so the log has no long silent gaps. */
export const HEARTBEAT_MS = 10 * 60_000;
/** After a quota pause, model work starts again this long after the quota's reset time. */
export const QUOTA_MARGIN_MS = 2 * 60_000;
/** A bug whose step failed on a transient outside error, after its retries, waits this long (D43). */
export const OUTSIDE_DEFER_MS = 10 * 60_000;
/** A bug is deferred for outside errors at most this many times; the next one stops it. */
export const MAX_OUTSIDE_DEFERRALS = 3;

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
 * bug only while `canStart()` is true. Returns false once it has nothing left to do, and `"wait"`
 * when it has nothing to do now but may later (mining failed): the night waits a poll, then calls again.
 */
export type Fill = (context: GateContext, canStart: () => boolean) => Promise<boolean | "wait">;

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
  /**
   * What a new night did with bugs earlier nights already worked on (D48): each is logged, and those
   * left out are kept for the morning report as carried over.
   */
  history?: readonly HistoryDecision[];
  steps: StepFns;
  ledgerPath?: string;
  /** Goes into a new night's id; set for a scratch ledger (D48). */
  nightTag?: string;
  journalPath?: string;
  log?: RunLogOptions;
  now?: Clock;
  /** The gate lane; without it, bugs stay at `pr_open` and the night ends when the work lane is empty. */
  gate?: GatePass;
  /**
   * Live nights: reruns the bug bank before new bugs are queued (D55). A failure is logged and the
   * night goes on; the work lane never waits on it beyond its own time limit.
   */
  bank?: (context: GateContext) => Promise<unknown>;
  /** Live nights: deletes the target's expired lessons before any work starts (D59). */
  purgeLessons?: (now: Date, log: (message: string) => void) => Promise<void>;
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
 * deferred. Safe to kill at any moment and run again; SIGINT and SIGTERM are recorded as a deliberate
 * stop (D61). The gate lane also watches the PRs of earlier
 * nights of the target that are still waiting at `pr_open` or `gate_passed` (D48).
 *
 * With a deadline, the night fills its window: once the live queue is empty it keeps the gate lane
 * polling and runs `fill` (backtest batches), starts no new work `STOP_BEFORE_MS` before the
 * deadline, and ends then. A heartbeat line is logged every `HEARTBEAT_MS`. The morning report is
 * written whenever the night runner ends.
 *
 * When a step throws `QuotaExhaustedError`, the bug keeps its state and checkpoint and the night
 * pauses until the reset time plus `QUOTA_MARGIN_MS`, polling the gate lane and logging heartbeats,
 * then resumes that bug first (D40). The pause is kept in the ledger, so a restart keeps waiting. A
 * reset after the night's stop time ends the night instead.
 */
export async function runNight(options: NightOptions): Promise<NightSummary> {
  const now = options.now ?? options.log?.now;
  const clock = now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  const pollMs = options.pollMs ?? GATE_POLL_MS;
  const ledger = openLedger(options.ledgerPath ?? DEFAULT_LEDGER_PATH, { now });
  const journal = await openJournal(options.journalPath ?? DEFAULT_JOURNAL_PATH);
  let stopListening: (() => void) | undefined;
  try {
    const { night, resumed } = startOrResumeNight(ledger, options.target, options.baseSha, options.nightTag);
    const log = openRunLog(night.id, { now, ...options.log });
    log(`${resumed ? "resuming" : "starting"} night ${night.id} for ${night.target} at base ${night.baseSha}`);
    log(`log file: ${nightLogPath(night.id, options.log?.runsDir)}`);
    if (resumed && night.baseSha !== options.baseSha) {
      log(`keeping the night's base ${night.baseSha}; ignoring ${options.baseSha}`);
    }
    recordNightEvent(ledger, night.id, resumed ? "resume" : "start");
    stopListening = onStopSignal((signal) => {
      recordNightEvent(ledger, night.id, "stopped", signal);
      log(`stopped by ${signal}; the same command resumes the night`);
    });
    await options.purgeLessons?.(ledger.now(), log);
    if (options.bank !== undefined) {
      try {
        await options.bank({ ledger, journal, nightId: night.id, log });
      } catch (error) {
        log(`bug bank: the rerun failed, going on with the night: ${(error as Error).message}`);
      }
    }
    const added = enqueueBugs(ledger, night.id, options.bugs);
    log(`queued ${added} new bug(s)`);
    keepHistory(ledger, night.id, options.history ?? [], log);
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
    const gateWaiting = () =>
      options.gate === undefined
        ? []
        : [...unfinishedBugs(ledger, night.id).filter((bug) => GATE_LANE_STATES.includes(bug.state)), ...earlierBugsIn(ledger, night.id, GATE_LANE_STATES)];
    let paused: QuotaPause | undefined;
    const stopHeartbeat = (options.every ?? realEvery)(options.heartbeatMs ?? HEARTBEAT_MS, () => {
      const left = deadline === undefined ? "" : `; ${Math.max(0, Math.round((Date.parse(deadline) - clock().getTime()) / 60_000))} min to the deadline`;
      const pause = paused === undefined ? "" : `; paused for the model quota until ${localTime(new Date(paused.resumeAt))}`;
      log(`heartbeat: ${describe(statesOf(ledger, night.id))}${left}${pause}`);
    });

    // The bug whose step hit the quota goes first once the pause is over.
    let resumeFirst: string | undefined;
    // Waits out a quota pause in steps of at most `pollMs`, polling the gate lane, which uses no model.
    const waitOut = async (pause: QuotaPause) => {
      paused = pause;
      const resumeAt = Date.parse(pause.resumeAt);
      while (clock().getTime() < resumeAt && canStart()) {
        const untilCutoff = cutoff === undefined ? pollMs : cutoff - clock().getTime();
        await sleep(Math.max(0, Math.min(pollMs, resumeAt - clock().getTime(), untilCutoff)));
        if (gateWaiting().length > 0) {
          await gatePass();
        }
      }
      paused = undefined;
      endQuotaPause(ledger, pause.id);
      resumeFirst = pause.bugId;
      log(`model quota pause over${pause.bugId === undefined ? "" : `; resuming bug ${pause.bugId}`}`);
    };
    // Records the pause; returns false when the quota comes back after the night's stop time.
    const pauseFor = async (error: QuotaExhaustedError, bugId: string | undefined): Promise<boolean> => {
      const resumeAt = new Date(error.resetsAt.getTime() + QUOTA_MARGIN_MS);
      const endsNight = cutoff !== undefined && resumeAt.getTime() >= cutoff;
      const pause = recordQuotaPause(ledger, night.id, {
        ...(bugId === undefined ? {} : { bugId }),
        resetsAt: error.resetsAt.toISOString(),
        resumeAt: resumeAt.toISOString(),
        endsNight,
      });
      if (endsNight) {
        log(
          `model quota exhausted; it resets at ${localTime(error.resetsAt)}, after the night's stop time ` +
            `${localTime(new Date(cutoff as number))}: ending the night`,
          bugId,
        );
        return false;
      }
      log(`model quota exhausted; pausing until ${localTime(resumeAt)}`, bugId);
      await waitOut(pause);
      return true;
    };

    let running: string | undefined;
    let filling = options.fill !== undefined && cutoff !== undefined;
    // One pass of the work lane, then the filler or a wait; says whether the night goes on.
    const round = async (): Promise<boolean> => {
      let ran = 0;
      for (const bug of workOrder(ledger, night.id, clock(), resumeFirst)) {
        if (!canStart()) {
          break;
        }
        running = bug.id;
        resumeFirst = bug.id === resumeFirst ? undefined : resumeFirst;
        await runOne(deps, bug);
        running = undefined;
        ran++;
        await gatePass();
      }
      if (!canStart()) {
        log(`less than ${Math.round((options.stopBeforeMs ?? STOP_BEFORE_MS) / 60_000)} min to the deadline: starting no new work`);
        return false;
      }
      if (ran > 0) {
        return true;
      }
      const waiting = gateWaiting();
      const deferred = unfinishedBugs(ledger, night.id).flatMap((bug) => (bug.deferredUntil === undefined ? [] : [Date.parse(bug.deferredUntil)]));
      if (filling) {
        const filled = await (options.fill as Fill)({ ledger, journal, nightId: night.id, log }, canStart);
        filling = filled !== false;
        await gatePass();
        if (filled === true) {
          return true;
        }
        if (!filling) {
          log("nothing left to fill the night with");
        }
      }
      // A night with a deadline lasts its window: idle, with heartbeats, until the cutoff.
      if (waiting.length === 0 && deferred.length === 0 && cutoff === undefined) {
        return false;
      }
      const untilDeferred = deferred.length === 0 ? pollMs : Math.min(...deferred) - clock().getTime();
      const untilCutoff = cutoff === undefined ? pollMs : cutoff - clock().getTime();
      await sleep(Math.max(0, Math.min(pollMs, untilDeferred, untilCutoff)));
      if (waiting.length > 0) {
        await gatePass();
      }
      return true;
    };

    // Every retried outside call is one line in the night's log and one row for the report (D42, D43).
    const stopRetryLog = onRetry((line) => {
      log(line, running);
      recordOutsideError(ledger, night.id, "retried", line, running);
    });
    try {
      // A process killed during a pause left it open: keep waiting for the stored time.
      const open = openQuotaPause(ledger, night.id);
      if (open !== undefined) {
        log(`resuming a model quota pause; waiting until ${localTime(new Date(open.resumeAt))}`, open.bugId);
        await waitOut(open);
      }
      let goOn = true;
      while (goOn) {
        try {
          goOn = await round();
        } catch (error) {
          if (!(error instanceof QuotaExhaustedError)) {
            throw error;
          }
          const bugId = running;
          running = undefined;
          goOn = await pauseFor(error, bugId);
        }
      }
    } finally {
      stopRetryLog();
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
    stopListening?.();
    journal.close();
    closeLedger(ledger);
  }
}

/**
 * The work lane's order: gate rounds (a failed gate is high priority), bugs with a checkpoint (they
 * were interrupted), the untouched ones, and last the deferred bugs whose wait is over; each group
 * in queue order. Deferred bugs still waiting are left out. `first`, the bug a quota pause
 * interrupted, goes before all of them.
 */
function workOrder(ledger: Ledger, nightId: string, now: Date, first?: string): Bug[] {
  const work = unfinishedBugs(ledger, nightId).filter(
    (bug) => WORK_LANE_STATES.includes(bug.state) || bug.state === "gate_failed",
  );
  const due = work.filter((bug) => bug.deferredUntil === undefined || Date.parse(bug.deferredUntil) <= now.getTime());
  const deferred = due.filter((bug) => bug.deferredUntil !== undefined);
  const rest = due.filter((bug) => bug.deferredUntil === undefined);
  const rounds = rest.filter((bug) => inGateRound(bug));
  const started = rest.filter((bug) => !rounds.includes(bug) && loadCheckpoint(ledger, nightId, bug.id) !== undefined);
  const untouched = rest.filter((bug) => !rounds.includes(bug) && !started.includes(bug));
  const order = [...rounds, ...started, ...untouched, ...deferred];
  return [...order.filter((bug) => bug.id === first), ...order.filter((bug) => bug.id !== first)];
}

/** Logs one line per bug an earlier night worked on, and keeps those left out as carried over. */
function keepHistory(ledger: Ledger, nightId: string, history: readonly HistoryDecision[], log: RunLog): void {
  for (const decision of history) {
    log(`${decision.queue ? "queued again" : "not queued"}: ${decision.reason}`, decision.bugId);
  }
  const carried = history
    .filter((decision) => !decision.queue)
    .map(({ bugId, title, url, fromNight, reason }) => ({ bugId, title, ...(url === undefined ? {} : { url }), fromNight, reason }));
  if (carried.length > 0) {
    recordCarriedOver(ledger, nightId, carried);
    log(`carried over ${carried.length} bug(s) from earlier nights`);
  }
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
    // The quota is not the bug's fault: it keeps its state and checkpoint while the night pauses.
    if (error instanceof QuotaExhaustedError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    const now = getBug(deps.ledger, deps.nightId, bug.id);
    if (now?.deferredUntil !== undefined && now.state !== "stopped") {
      deps.log(`deferred until ${now.deferredUntil}, staying ${now.state}: ${message}`, bug.id);
      return;
    }
    const outside = outsideError(error);
    if (outside?.transient === true && now !== undefined && now.state !== "stopped" && deferForOutsideError(deps, now, message)) {
      return;
    }
    const reason = `error: ${message}`;
    deps.log(`stopping: ${reason}`, bug.id);
    if (now?.state !== "stopped") {
      moveBug(deps.ledger, deps.nightId, bug.id, "stopped", reason);
    }
    if (outside !== undefined) {
      recordOutsideError(deps.ledger, deps.nightId, "stopped", message, bug.id);
    }
  }
}

/**
 * A step that failed on a transient outside error after its retries: the bug keeps its state and
 * checkpoint and waits `OUTSIDE_DEFER_MS` for a later pass, at most `MAX_OUTSIDE_DEFERRALS` times.
 * Returns false when it has used them all, and the bug stops.
 */
function deferForOutsideError(deps: BugRunDeps, bug: Bug, message: string): boolean {
  if (countOutsideErrors(deps.ledger, deps.nightId, "deferred", bug.id) >= MAX_OUTSIDE_DEFERRALS) {
    deps.log(`outside error, deferred ${MAX_OUTSIDE_DEFERRALS} times already`, bug.id);
    return false;
  }
  const until = new Date(deps.ledger.now().getTime() + OUTSIDE_DEFER_MS).toISOString();
  deferBug(deps.ledger, deps.nightId, bug.id, until);
  recordOutsideError(deps.ledger, deps.nightId, "deferred", message, bug.id);
  deps.log(`outside error; deferred until ${until}, staying ${bug.state}: ${message}`, bug.id);
  return true;
}

function describe(states: Record<string, BugState>): string {
  const counts = new Map<BugState, number>();
  for (const state of Object.values(states)) {
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return [...counts].map(([state, n]) => `${n} ${state}`).join(", ") || "no bugs";
}
