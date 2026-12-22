import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  backtestTarget,
  closeLedger,
  countOutsideErrors,
  DEFAULT_LEDGER_PATH,
  enqueueBugs,
  finishNight,
  getBug,
  getNight,
  getNote,
  keepDeadline,
  listBugs,
  listNightEvents,
  moveBug,
  recordNightEvent,
  recordOutsideError,
  replaceDeadline,
  openLedger,
  setNote,
  startOrResumeNight,
  type Baseline,
  type Bug,
  type Ledger,
  type Night,
} from "../ledger/index.js";
import { localTime } from "../log.js";
import { onRetry, outsideError } from "../net/retry.js";
import { GATE_POLL_MS, HEARTBEAT_MS, markStarted, MAX_OUTSIDE_DEFERRALS, realEvery, STOP_BEFORE_MS, type Every, type Fill } from "../night-runner.js";
import { resumeBug, type StepFns } from "../omega/bug-workflow.js";
import { DEFAULT_JOURNAL_PATH, openJournal, type Journal } from "../omega/effects.js";
import { quotaPauser } from "../quota-pause.js";
import { realSteps, type RealStepDeps } from "../roles/steps.js";
import type { Reproduction } from "../roles/verifier.js";
import { openRunLog, type RunLog, type RunLogOptions } from "../run-log.js";
import { onStopSignal } from "../stop-signal.js";
import { BaselineError, ensureBaseline } from "../target/baseline.js";
import { repoName, type TargetConfig } from "../target/config.js";
import { ensureEnvAt, type TargetEnv } from "../target/env.js";
import type { Clone } from "../target/git.js";
import { QuotaExhaustedError } from "../tirion/quota.js";
import { backtestBugId, sharedFix, type BacktestCase, type Mine } from "./miner.js";
import { scoreBug, type Score } from "./scorer.js";
import { writeScorecard } from "./scorecard.js";
import { settledCases, type Settled } from "./settled.js";
import { backtestBugDir, DEFAULT_BACKTEST_ROOT, historyFreeWorkspace, rootCommit } from "./workspace.js";

/** Backtest bugs run in batches of this many, so a night can fill its time a little at a time. */
export const BATCH_SIZE = 3;
/** A backtest night's base: every bug has its own, in its case. */
export const BACKTEST_BASE = "history";
/** After mining failed, the live night's filler waits this long before it mines again (D43). */
export const MINE_AGAIN_MS = 5 * 60_000;

export { backtestTarget };

export interface BacktestContext {
  ledger: Ledger;
  journal: Journal;
  log: RunLog;
  /**
   * The live night this backtest fills, when it fills one: its morning report counts the backtest's
   * baseline errors, as it counts mining failures (D43, D54). Alone, the backtest night counts them.
   */
  nightId?: string;
}

/** The night whose morning report counts a backtest bug's baseline error. */
const reportNight = (context: BacktestContext, night: Night) => context.nightId ?? night.id;

export interface BacktestDeps {
  config: TargetConfig;
  /** Finds up to `limit` past bugs; the miner in a real night. */
  mine: Mine;
  /** The work-lane steps for one bug in its own workspace and environment; locate and publish are replaced. */
  stepsFor: (context: BacktestContext, night: Night, bug: Bug, kase: BacktestCase) => Promise<StepFns>;
  /** The hidden scorer for one bug, run only once the agent is done with it. */
  score: (context: BacktestContext, night: Night, bug: Bug, kase: BacktestCase) => Promise<Score>;
  /** Where the scorecard goes; `runs` by default. */
  runsDir?: string;
}

/**
 * Starts or resumes the backtest night for the fork, and records which. A scratch ledger's `tag`
 * goes into a new night's id, so its workspaces are never shared with a real backtest night (D48).
 */
export function openBacktestNight(ledger: Ledger, key: string, tag?: string): { night: Night; resumed: boolean } {
  const started = startOrResumeNight(ledger, backtestTarget(key), BACKTEST_BASE, tag);
  recordNightEvent(ledger, started.night.id, started.resumed ? "resume" : "start");
  return started;
}

/** Queues mined cases, each with its case note. Cases already queued are left as they are. */
export function queueCases(ledger: Ledger, config: TargetConfig, nightId: string, cases: readonly BacktestCase[]): number {
  let added = 0;
  for (const kase of cases) {
    const id = backtestBugId(config, kase.issue.number);
    added += enqueueBugs(ledger, nightId, [{ id, title: kase.issue.title, body: kase.issue.body, url: kase.issue.url }]);
    setNote(ledger, nightId, id, "backtest_case", kase);
  }
  return added;
}

/** Backtest bugs not scored yet, in queue order. */
export function unscoredBugs(ledger: Ledger, nightId: string): Bug[] {
  return listBugs(ledger, nightId).filter((bug) => getNote<Score>(ledger, nightId, bug.id, "score") === undefined);
}

/** Which bug a batch takes first, before queue order, and who hears that a bug starts. */
export interface BatchOrder {
  first?: string;
  onStart?: (bugId: string) => void;
}

/**
 * Runs up to `size` unscored bugs: each through triage, reproduce, verify and fix in its own
 * workspace (locate and publish skipped), then the hidden scorer. The scorecard is rewritten after
 * each bug. Returns how many bugs it ran.
 */
export async function runBatch(
  context: BacktestContext,
  deps: BacktestDeps,
  nightId: string,
  canStart: () => boolean = () => true,
  size = BATCH_SIZE,
  { first, onStart }: BatchOrder = {},
): Promise<number> {
  const night = getNight(context.ledger, nightId) as Night;
  const unscored = unscoredBugs(context.ledger, nightId);
  const order = [...unscored.filter((bug) => bug.id === first), ...unscored.filter((bug) => bug.id !== first)];
  let ran = 0;
  for (const bug of order.slice(0, size)) {
    if (!canStart()) {
      break;
    }
    onStart?.(bug.id);
    await runOne(context, deps, night, bug);
    writeScorecard(context.ledger, nightId, deps.runsDir);
    ran++;
  }
  return ran;
}

const DONE: readonly string[] = ["fixed", "stopped"];

async function runOne(context: BacktestContext, deps: BacktestDeps, night: Night, bug: Bug): Promise<void> {
  const { ledger, log } = context;
  const kase = getNote<BacktestCase>(ledger, night.id, bug.id, "backtest_case");
  if (kase === undefined) {
    stop(context, night.id, bug.id, "backtest: no mined case was recorded for this bug");
    setNote(ledger, night.id, bug.id, "score", unscorable("no mined case was recorded"));
    return;
  }
  markStarted(ledger, night.id, bug.id);
  log(`backtest: base ${kase.baseSha.slice(0, 12)}, maintainers' fix in upstream PR ${kase.pr} (hidden)`, bug.id);
  const worked = DONE.includes(bug.state) ? "done" : await work(context, deps, night, bug, kase);
  if (worked === "later") {
    // A transient outside error: the bug stays unscored, and a later batch runs it again.
    return;
  }
  const done = getBug(ledger, night.id, bug.id) as Bug;
  let score: Score;
  if (worked !== "done") {
    // The scorer needs the same baseline: the case is a run error, and a later night tries it again (D54).
    score = unscorable(worked.baselineError);
  } else {
    try {
      score = await deps.score(context, night, done, kase);
    } catch (error) {
      const message = (error as Error).message;
      if (error instanceof BaselineError) {
        recordOutsideError(ledger, reportNight(context, night), "baseline", message, bug.id);
      }
      score = unscorable(`the scorer failed: ${message}`);
    }
  }
  setNote(ledger, night.id, bug.id, "score", score);
  log(`backtest: ${done.state}; hidden scorer: ${score.verdict} (${score.detail}); our test agrees with the real fix: ${score.ourTestAgrees}`, bug.id);
}

/** How `work` left a bug: done, to run in a later batch, or stopped because its base's suite could not run. */
type Worked = "done" | "later" | { baselineError: string };

/**
 * Works one bug until it is `fixed` or `stopped`, and returns `done`. Returns `later`, leaving the
 * bug's state and checkpoint, when a step failed on a transient outside error, at most
 * `MAX_OUTSIDE_DEFERRALS` times per bug (D43). A baseline error stops the bug as an outside error of
 * its own kind, not a stop of the bug's own (D54).
 */
async function work(context: BacktestContext, deps: BacktestDeps, night: Night, bug: Bug, kase: BacktestCase): Promise<Worked> {
  const { ledger, log } = context;
  try {
    const steps = await deps.stepsFor(context, night, bug, kase);
    const backtestSteps: StepFns = {
      ...steps,
      locate: async ({ ledger: l, nightId, bug: b }) => {
        setNote(l, nightId, b.id, "locate", { located: false, reason: "backtest: the workspace has no history to bisect" });
        return { skipped: true };
      },
      // The backtest measures the Fixer; the Skeptic challenges live fixes only (D56).
      challenge: async () => ({ skipped: true }),
      publish: async () => ({ skipped: true }),
    };
    const state = await resumeBug({ ledger, journal: context.journal, nightId: night.id, steps: backtestSteps, log }, bug);
    if (!DONE.includes(state)) {
      stop(context, night.id, bug.id, `error: the backtest made no progress at ${state}`);
    }
  } catch (error) {
    // The model quota is not the bug's fault: it keeps its state and checkpoint, and the night pauses.
    if (error instanceof QuotaExhaustedError) {
      throw error;
    }
    const message = (error as Error).message;
    if (error instanceof BaselineError) {
      stop(context, night.id, bug.id, `error: ${message}`);
      recordOutsideError(ledger, reportNight(context, night), "baseline", message, bug.id);
      log("outside error (baseline): the suite could not run at this base; a later backtest night tries the case again", bug.id);
      return { baselineError: message };
    }
    const outside = outsideError(error);
    const deferrals = countOutsideErrors(ledger, night.id, "deferred", bug.id);
    if (outside?.transient === true && deferrals < MAX_OUTSIDE_DEFERRALS && getBug(ledger, night.id, bug.id)?.state !== "stopped") {
      recordOutsideError(ledger, night.id, "deferred", message, bug.id);
      log(`outside error; leaving the bug for a later batch: ${message}`, bug.id);
      return "later";
    }
    stop(context, night.id, bug.id, `error: ${message}`);
    if (outside !== undefined) {
      recordOutsideError(ledger, night.id, "stopped", message, bug.id);
    }
  }
  return "done";
}

function stop(context: BacktestContext, nightId: string, bugId: string, reason: string): void {
  if (getBug(context.ledger, nightId, bugId)?.state !== "stopped") {
    context.log(`stopping: ${reason}`, bugId);
    moveBug(context.ledger, nightId, bugId, "stopped", reason);
  }
}

const unscorable = (detail: string): Score => ({ verdict: "cannot score", detail, oracle: [], ourTestAgrees: "n/a", agreeDetail: detail });

/** What `--fresh` sees of earlier backtest nights: nothing (D57). */
export const NOTHING_SETTLED: Settled = { settled: new Set(), capped: new Map() };

/** A case a new backtest night leaves out, and why. */
export interface LeftOut {
  kase: BacktestCase;
  why: string;
  /** A verdict on an earlier night; the same run error on `MAX_RUN_ERROR_NIGHTS` of them (D54); or the fix of a case this night queues (D63). */
  kind: "settled" | "capped" | "shared fix";
}

/** Tells the miner which issues' cases `chooseCases` will leave out for what earlier nights settled. */
export const leftOutBy =
  (config: TargetConfig, earlier: Settled) =>
  (issue: number): boolean => {
    const id = backtestBugId(config, issue);
    return earlier.settled.has(id) || earlier.capped.has(id);
  };

/**
 * Which mined cases a new backtest night queues, up to `limit`, in the miner's order: not those an
 * earlier night settled (`earlier`), nor one whose fixing PR a queued case has (D63). The cases past `limit` are neither queued nor left out.
 */
export function chooseCases(
  config: TargetConfig,
  mined: readonly BacktestCase[],
  earlier: Settled,
  limit: number,
): { queue: BacktestCase[]; leftOut: LeftOut[] } {
  const queue: BacktestCase[] = [];
  const leftOut: LeftOut[] = [];
  const caseOfFix = new Map<number, number>();
  for (const kase of mined) {
    const id = backtestBugId(config, kase.issue.number);
    const why = earlier.capped.get(id);
    const holder = caseOfFix.get(kase.pr);
    if (why !== undefined) {
      leftOut.push({ kase, why, kind: "capped" });
    } else if (earlier.settled.has(id)) {
      leftOut.push({ kase, why: "an earlier backtest night already scored it", kind: "settled" });
    } else if (holder !== undefined) {
      leftOut.push({ kase, why: sharedFix(kase.pr, holder), kind: "shared fix" });
    } else if (queue.length < limit) {
      queue.push(kase);
      caseOfFix.set(kase.pr, kase.issue.number);
    }
  }
  return { queue, leftOut };
}

/**
 * Mines cases once, when the backtest night has no bugs yet, and queues them, leaving out cases an
 * earlier backtest night of the same fork settled: scored with a verdict, or stopped by the same run
 * error on `MAX_RUN_ERROR_NIGHTS` nights, which is logged (D54). A case stopped only by a run error
 * is queued again. Of cases with the same fixing PR only the first is queued, also when the backtest
 * fills a live night (D63). With `fresh`, earlier nights are ignored (D57). Returns how many bugs the night has.
 */
export async function ensureQueued(context: BacktestContext, deps: BacktestDeps, nightId: string, limit: number, fresh = false): Promise<number> {
  if (listBugs(context.ledger, nightId).length === 0) {
    const earlier = fresh ? NOTHING_SETTLED : settledCases(context.ledger, backtestTarget(deps.config.key));
    const left = earlier.settled.size + earlier.capped.size;
    const mined = await deps.mine(limit + left, leftOutBy(deps.config, earlier));
    const { queue: cases, leftOut } = chooseCases(deps.config, mined, earlier, limit);
    for (const { kase, why, kind } of leftOut) {
      if (kind === "capped") {
        context.log(`backtest: left out: ${why}`, backtestBugId(deps.config, kase.issue.number));
      } else if (kind === "shared fix") {
        context.log(`backtest: skipping upstream issue ${kase.issue.number}: ${why}`);
      }
    }
    const added = queueCases(context.ledger, deps.config, nightId, cases);
    context.log(`backtest: queued ${added} past bug(s) in ${nightId}`);
  }
  return listBugs(context.ledger, nightId).length;
}

/** Marks the backtest night finished once every bug is scored, so the next backtest starts a new one. */
function finishIfScored(ledger: Ledger, nightId: string): boolean {
  const done = unscoredBugs(ledger, nightId).length === 0;
  if (done) {
    finishNight(ledger, nightId);
  }
  return done;
}

export interface BacktestOptions {
  deps: BacktestDeps;
  /** How many past bugs a new backtest night mines. */
  limit: number;
  ledgerPath?: string;
  journalPath?: string;
  /** A scratch ledger's tag for the night's id (D48). */
  nightTag?: string;
  /** Queue cases earlier backtest nights settled too (D57). */
  fresh?: boolean;
  /** From `--until` or `--hours`: no bug starts in the last `STOP_BEFORE_MS` before it. */
  deadline?: Date;
  log?: RunLogOptions;
  /** Waits `ms`; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** The longest single sleep of a quota pause. */
  pollMs?: number;
  /** The heartbeat timer; replaced in tests. */
  every?: Every;
}

/**
 * The deadline of this run, kept in the ledger. A run that goes on after a kill or a stop keeps the
 * one it was given, as a live night does. Once it has passed, or the last run ended by itself, the
 * new command line decides; otherwise a backtest stopped by its deadline could never be finished.
 */
function runDeadline(ledger: Ledger, night: Night, given: Date | undefined): string | undefined {
  // The last event is this process's own start or resume.
  const endedCleanly = listNightEvents(ledger, night.id).at(-2)?.kind === "end";
  if (night.deadline !== undefined && (endedCleanly || Date.parse(night.deadline) <= ledger.now().getTime())) {
    replaceDeadline(ledger, night.id, given);
  }
  return keepDeadline(ledger, night.id, given);
}

/**
 * Runs batches until every bug is scored or the stop time has come. When the model quota runs out,
 * it pauses as a live night does (D40, D62), then resumes the same bug first; a quota that comes
 * back only after the stop time ends the run.
 */
async function runBatches(context: BacktestContext, options: BacktestOptions, nightId: string, deadline: string | undefined): Promise<void> {
  const { ledger, log } = context;
  const cutoff = deadline === undefined ? undefined : Date.parse(deadline) - STOP_BEFORE_MS;
  if (deadline !== undefined) {
    log(`deadline ${deadline}; no new work after ${new Date(cutoff as number).toISOString()}`);
  }
  const canStart = () => cutoff === undefined || ledger.now().getTime() < cutoff;
  let running: string | undefined;
  let first: string | undefined;
  const pauser = quotaPauser({
    ledger,
    nightId,
    log,
    clock: ledger.now,
    sleep: options.sleep ?? ((ms) => delay(ms).then(() => undefined)),
    pollMs: options.pollMs ?? GATE_POLL_MS,
    what: "backtest",
    ...(cutoff === undefined ? {} : { cutoff }),
    onOver: (bugId) => {
      first = bugId;
    },
  });
  const stopHeartbeat = (options.every ?? realEvery)(HEARTBEAT_MS, () => {
    const total = listBugs(ledger, nightId).length;
    const paused = pauser.current();
    const pause = paused === undefined ? "" : `; paused for the model quota until ${localTime(new Date(paused.resumeAt))}`;
    log(`heartbeat: ${total - unscoredBugs(ledger, nightId).length} of ${total} past bug(s) scored${pause}`);
  });
  const onStart = (bugId: string) => {
    running = bugId;
  };
  try {
    // A process killed during a pause left it open: keep waiting for the stored time.
    let goOn = await pauser.resumeOpen();
    while (goOn) {
      try {
        goOn = (await runBatch(context, options.deps, nightId, canStart, BATCH_SIZE, { ...(first === undefined ? {} : { first }), onStart })) > 0;
        first = undefined;
        if (!canStart() && unscoredBugs(ledger, nightId).length > 0) {
          log(`less than ${Math.round(STOP_BEFORE_MS / 60_000)} min to the deadline: starting no new work`);
          goOn = false;
        }
      } catch (error) {
        if (!(error instanceof QuotaExhaustedError)) {
          throw error;
        }
        goOn = await pauser.pauseFor(error, running);
      }
    }
  } finally {
    stopHeartbeat();
  }
}

/**
 * `npm run night -- --backtest`: starts or resumes the backtest night, mines and queues past bugs
 * once, runs them in batches until every one is scored or the deadline is near, and writes the
 * scorecard. It waits out the model quota (D62). Safe to kill and run again: a bug goes on from its
 * last checkpoint, and a scored bug is never run again.
 */
export async function runBacktest(options: BacktestOptions): Promise<{ nightId: string; scorecard: string; finished: boolean }> {
  const ledger = openLedger(options.ledgerPath ?? DEFAULT_LEDGER_PATH, { now: options.log?.now });
  const journal = await openJournal(options.journalPath ?? DEFAULT_JOURNAL_PATH);
  let stopListening: (() => void) | undefined;
  try {
    const { night, resumed } = openBacktestNight(ledger, options.deps.config.key, options.nightTag);
    const log = openRunLog(night.id, options.log);
    log(`${resumed ? "resuming" : "starting"} backtest night ${night.id} for ${options.deps.config.key}`);
    stopListening = onStopSignal((signal) => {
      recordNightEvent(ledger, night.id, "stopped", signal);
      log(`stopped by ${signal}; the same command resumes the backtest`);
    });
    const deadline = runDeadline(ledger, night, options.deadline);
    const context = { ledger, journal, log };
    const stopRetryLog = onRetry((line) => log(line));
    try {
      await ensureQueued(context, options.deps, night.id, options.limit, options.fresh);
    } catch (error) {
      stopRetryLog();
      // With nothing else to do, a backtest that cannot mine ends here; run it again later.
      throw new Error(`backtest: mining past bugs failed: ${(error as Error).message}`, { cause: error });
    }
    try {
      await runBatches(context, options, night.id, deadline);
    } finally {
      stopRetryLog();
    }
    const scorecard = writeScorecard(ledger, night.id, options.deps.runsDir);
    const finished = finishIfScored(ledger, night.id);
    recordNightEvent(ledger, night.id, "end");
    const left = unscoredBugs(ledger, night.id).length;
    log(`${finished ? "backtest done" : `backtest stopped with ${left} bug(s) not scored yet`}; scorecard: ${scorecard}`);
    return { nightId: night.id, scorecard, finished };
  } finally {
    stopListening?.();
    journal.close();
    closeLedger(ledger);
  }
}

/**
 * The live night's filler: on its first call, starts or resumes the backtest night and mines `limit`
 * past bugs if it has none; each call then runs one batch of `BATCH_SIZE`, starting a bug only while
 * `canStart()` is true. Returns false once every bug is scored. When mining fails, it logs why, counts
 * it in the live night's outside errors, and returns `"wait"`; it mines again on a call at least
 * `MINE_AGAIN_MS` later (D43).
 */
export function backtestFill(deps: BacktestDeps, limit: number): Fill {
  let nightId: string | undefined;
  let queued = false;
  let mineAfter = 0;
  return async (context, canStart) => {
    if (nightId === undefined) {
      const { night, resumed } = openBacktestNight(context.ledger, deps.config.key);
      context.log(`${resumed ? "resuming" : "starting"} backtest night ${night.id} to fill the time`);
      nightId = night.id;
    }
    if (!queued) {
      const now = context.ledger.now().getTime();
      if (now < mineAfter) {
        return "wait";
      }
      try {
        await ensureQueued(context, deps, nightId, limit);
        queued = true;
      } catch (error) {
        const message = (error as Error).message;
        mineAfter = now + MINE_AGAIN_MS;
        context.log(`backtest: mining past bugs failed; trying again after ${new Date(mineAfter).toISOString()}: ${message}`);
        recordOutsideError(context.ledger, context.nightId, "mining", message);
        return "wait";
      }
    }
    const ran = await runBatch(context, deps, nightId, canStart);
    if (!canStart()) {
      return true;
    }
    if (finishIfScored(context.ledger, nightId)) {
      context.log(`backtest night ${nightId}: every bug is scored`);
      return false;
    }
    return ran > 0;
  };
}

export interface RealBacktestDeps {
  config: TargetConfig;
  clone: Clone;
  mine: BacktestDeps["mine"];
  root?: string;
  runsDir?: string;
  /** Replaces parts of the real steps, such as the Tirion runner; for tests. */
  steps?: Partial<RealStepDeps>;
}

/**
 * The real backtest: each bug gets a history-free workspace at its base (`<root>/<night>/<bug>/work`),
 * a venv for its base built from a history-free copy of its own, and a baseline of the full suite at
 * its base. The scorer works beside the workspace, after the agent is done.
 */
export function realBacktestDeps(deps: RealBacktestDeps): BacktestDeps {
  const root = deps.root ?? DEFAULT_BACKTEST_ROOT;
  const { config, clone } = deps;
  const prepared = async (context: BacktestContext, bug: Bug, kase: BacktestCase): Promise<{ env: TargetEnv; baseline: Baseline }> => {
    const say = (message: string) => context.log(message, bug.id);
    const source = await historyFreeWorkspace(clone, kase.baseSha, join(root, "env-src", `${repoName(config.fork)}-${kase.baseSha.slice(0, 12)}`));
    const env = await ensureEnvAt(config, source.dir, kase.baseSha, { log: say });
    const baseline = await ensureBaseline(context.ledger, config, clone, env, kase.baseSha, { log: say });
    return { env, baseline };
  };
  return {
    config,
    mine: deps.mine,
    runsDir: deps.runsDir,
    stepsFor: async (context, night, bug, kase) => {
      const { env, baseline } = await prepared(context, bug, kase);
      const ws = await historyFreeWorkspace(clone, kase.baseSha, join(backtestBugDir(root, night.id, bug.id), "work"));
      return realSteps({ config, clone, env, baseline, ...deps.steps, workspace: async () => ({ worktree: ws.dir, base: ws.root }) });
    },
    score: async (context, night, bug, kase) => {
      const { env, baseline } = await prepared(context, bug, kase);
      const dir = backtestBugDir(root, night.id, bug.id);
      const work = join(dir, "work");
      const agent = existsSync(join(work, ".git")) ? { dir: work, root: await rootCommit(work) } : undefined;
      const repro = getNote<Reproduction>(context.ledger, night.id, bug.id, "repro");
      const frozen = bug.testPath !== undefined && repro !== undefined ? { testPath: bug.testPath, testId: repro.testId } : undefined;
      return scoreBug({ clone, kase, agent, fixed: bug.state === "fixed", frozen, python: env.python, baseline, testDir: config.testDir, dir });
    },
  };
}
