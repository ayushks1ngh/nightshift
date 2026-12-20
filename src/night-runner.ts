import { WORK_LANE_STATES, type BugState } from "./bug/states.js";
import {
  closeLedger,
  DEFAULT_LEDGER_PATH,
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
} from "./ledger/index.js";
import { resumeBug, type BugRunDeps, type StepFns } from "./omega/bug-workflow.js";
import { DEFAULT_JOURNAL_PATH, openJournal } from "./omega/effects.js";
import { nightLogPath, openRunLog, type RunLogOptions } from "./run-log.js";
import type { Clock } from "./log.js";

export interface NightOptions {
  target: string;
  baseSha: string;
  bugs: readonly BugInput[];
  steps: StepFns;
  ledgerPath?: string;
  journalPath?: string;
  log?: RunLogOptions;
  now?: Clock;
}

export interface NightSummary {
  nightId: string;
  baseSha: string;
  resumed: boolean;
  states: Record<string, BugState>;
  finished: boolean;
}

/**
 * Runs one night: starts or resumes the night for the target, queues the bugs, resumes the bugs that
 * have a checkpoint, then runs the rest one at a time. A bug that throws is stopped with the error as
 * its reason, and the night goes on. Safe to kill at any moment and run again.
 */
export async function runNight(options: NightOptions): Promise<NightSummary> {
  const now = options.now ?? options.log?.now;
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
    for (const bug of workOrder(ledger, night.id)) {
      await runOne(deps, bug);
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

// Bugs with a checkpoint were interrupted: they go first, then the untouched ones, each in queue order.
function workOrder(ledger: BugRunDeps["ledger"], nightId: string): Bug[] {
  const work = unfinishedBugs(ledger, nightId).filter((bug) => WORK_LANE_STATES.includes(bug.state));
  const started = work.filter((bug) => loadCheckpoint(ledger, nightId, bug.id) !== undefined);
  return [...started, ...work.filter((bug) => !started.includes(bug))];
}

async function runOne(deps: BugRunDeps, bug: Bug): Promise<void> {
  try {
    const state = await resumeBug(deps, bug);
    deps.log(`workflow ended at ${state}`, bug.id);
  } catch (error) {
    const reason = `error: ${error instanceof Error ? error.message : String(error)}`;
    deps.log(`stopping: ${reason}`, bug.id);
    if (getBug(deps.ledger, deps.nightId, bug.id)?.state !== "stopped") {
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
