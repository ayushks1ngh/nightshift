import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { backtestTarget } from "../backtest/lane.js";
import type { Score } from "../backtest/scorer.js";
import { FINAL_STATES, STATES, WORK_LANE_STATES, type BugState } from "../bug/states.js";
import {
  bankHead,
  checkpointSavedAt,
  currentNight,
  earlierBugsIn,
  getNote,
  listBank,
  listBankFixes,
  listBankResults,
  listBugs,
  listEvents,
  listNightEvents,
  listNights,
  listQuotaPauses,
  listTirionRuns,
  loadCheckpoint,
  type BankStatus,
  type Bug,
  type Ledger,
  type Night,
  type NightEvent,
  type QuotaPause,
} from "../ledger/index.js";
import { lockPathFor, runningHolder, type LockDeps, type LockInfo } from "../lock.js";
import { GATE_LANE_STATES } from "../night-runner.js";
import { inGateRound, STEP_NAMES, type StepName } from "../omega/bug-workflow.js";
import { costOf, nightSpan, type Facts, type NightSpan } from "../report/facts.js";
import { keptTests, skepticLine, tally, type SkepticNote } from "../roles/skeptic.js";
import { DEFAULT_RUNS_DIR, nightLogPath } from "../run-log.js";
import { bankRerunInLog, readLogTail, stepInLog, type LogLine, type RunningStep } from "./log-tail.js";

/** How many of the night's last log lines the view shows. */
export const LAST_EVENTS = 8;

/** `running`: its process is alive. `down`: its last process left no clean end: a signal stopped it (`openStop` of its span), or it was killed or crashed. */
export type NightState = "running" | "ended" | "down";

export interface CurrentBug {
  bug: Bug;
  /** A workflow step; `setup` and `score` are the backtest's own work around the steps. */
  step: StepName | "setup" | "score";
  /** When the step started (ms). */
  since: number;
  /** For the challenge step: how far the Skeptic got (D56). */
  detail?: string;
}

export interface GateRow {
  bug: Bug;
  waitsFor: "CI" | "SonarQube gate" | "gate comment" | "the Fixer" | "a new push";
  round: number;
  since: number;
  /** From an earlier night of the target (D48). */
  earlier: boolean;
}

/** The bug bank's rerun at upstream's head (D55). */
export interface BankView {
  head: string;
  running: boolean;
  checked: number;
  total: number;
  counts: Record<BankStatus, number>;
  /** Tests that pass now and have no bisect result yet. */
  toBisect: number;
}

export interface BacktestView {
  nightId: string;
  scored: number;
  total: number;
  matches: number;
  current?: CurrentBug;
}

export interface SkepticTotals {
  challenged: number;
  sentBack: number;
  kept: number;
  gaps: number;
}

export interface Snapshot {
  /** When it was taken (ms). */
  now: number;
  night: Night;
  state: NightState;
  /** The process that holds the ledger's lock, whichever night it works on. */
  holder?: LockInfo;
  span: NightSpan;
  /** The quota pause going on, or the one that ended the night while its reset is still ahead. */
  pause?: QuotaPause;
  /** The work lane's bug; a backtest night's is in `backtest` while it runs. */
  current?: CurrentBug;
  counts: Record<BugState, number>;
  deferred: Bug[];
  bank?: BankView;
  gate: GateRow[];
  backtest?: BacktestView;
  skeptic: SkepticTotals;
  events: LogLine[];
  /** False when no log file was found and `events` are the ledger's state changes. */
  fromLog: boolean;
  costMicros: number;
  /** What the backtest that fills this night cost since the night began. */
  backtestCostMicros: number;
}

/** Tables and columns came with later versions; a night still written by an older one just lacks them. */
function orIfMissing<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch (error) {
    if (/no such (table|column)/.test((error as Error).message)) {
      return fallback;
    }
    throw error;
  }
}

const eventsOf = (ledger: Ledger, nightId: string): NightEvent[] => orIfMissing(() => listNightEvents(ledger, nightId), []);
const noteOf = <T>(ledger: Ledger, bug: Bug, key: Parameters<typeof getNote>[3]) => orIfMissing(() => getNote<T>(ledger, bug.nightId, bug.id, key), undefined);
const isBacktest = (night: Night) => night.target.startsWith(backtestTarget(""));
const ms = (iso: string) => Date.parse(iso);

/**
 * The night to show when none was named: a live night whose last process has not ended it, or else the
 * night a process touched last. A live night that fills its time runs a backtest night beside it, and
 * the live one is the one to show.
 */
export function pickNight(ledger: Ledger): Night | undefined {
  const nights = orIfMissing(() => listNights(ledger), []).map((night) => ({ night, last: eventsOf(ledger, night.id).at(-1) }));
  const live = nights.filter(({ night, last }) => !isBacktest(night) && night.status === "running" && last !== undefined && last.kind !== "end");
  const touched = ({ night, last }: (typeof nights)[number]) => ms(last?.at ?? night.startedAt);
  const newest = (some: typeof nights) => some.reduce<(typeof nights)[number] | undefined>((best, next) => (best === undefined || touched(next) >= touched(best) ? next : best), undefined);
  return (newest(live) ?? newest(nights))?.night;
}

export interface SnapshotDeps {
  lockDeps?: Pick<LockDeps, "alive" | "commandLine">;
  /** The `runs` folder for a night whose log is not beside its ledger. */
  runsDir?: string;
}

/** Everything the view shows about `nightId`, or about the night `pickNight` picks. Only reads. */
export function takeSnapshot(ledger: Ledger, nightId: string | undefined, deps: SnapshotDeps = {}): Snapshot | "no night" {
  const holder = runningHolder(lockPathFor(ledger.path), deps.lockDeps);
  // One read transaction, so every number is of the same moment while the crew goes on writing.
  return readTogether(ledger, () => {
    const night = nightId === undefined ? pickNight(ledger) : orIfMissing(() => listNights(ledger), []).find((n) => n.id === nightId);
    return night === undefined ? "no night" : build(ledger, night, holder, deps);
  });
}

function readTogether<T>(ledger: Ledger, work: () => T): T {
  ledger.db.exec("BEGIN");
  try {
    return work();
  } finally {
    ledger.db.exec("ROLLBACK");
  }
}

function stateOf(night: Night, events: readonly NightEvent[], holder: LockInfo | undefined): NightState {
  const last = events.at(-1);
  if (last === undefined ? night.status === "finished" : last.kind === "end") {
    return "ended";
  }
  if (last?.kind === "stopped") {
    return "down";
  }
  // The process that holds the lock took it before it started or resumed the night it works on.
  return holder !== undefined && last !== undefined && ms(last.at) >= ms(holder.startedAt) ? "running" : "down";
}

function build(ledger: Ledger, night: Night, holder: LockInfo | undefined, deps: SnapshotDeps): Snapshot {
  const now = ledger.now().getTime();
  const bugs = listBugs(ledger, night.id);
  const facts: Facts = { night, bugs, events: listEvents(ledger, night.id), runs: orIfMissing(() => listTirionRuns(ledger, night.id), []) };
  const processes = eventsOf(ledger, night.id);
  const state = stateOf(night, processes, holder);
  const log = readNightLog(ledger.path, night.id, deps.runsDir);
  const step = log === undefined ? undefined : stepInLog(log);
  const pause = pauseNow(ledger, night.id, state, now);
  const processStart = ms(processes.at(-1)?.at ?? night.startedAt);
  const backtestNight = backtestOf(ledger, night, state, processStart);
  const backtestRuns = backtestNight === undefined || backtestNight.id === night.id ? [] : listTirionRuns(ledger, backtestNight.id).filter((run) => run.at >= night.startedAt);
  const events = log ?? facts.events.map((e) => ({ at: e.at, scope: e.bugId, message: `${e.from} -> ${e.to}${e.reason === undefined ? "" : `: ${e.reason}`}` }));
  const current = state === "ended" || backtestNight?.id === night.id ? undefined : currentBug(ledger, bugs, step, processStart, pause);
  const bank = bankView(ledger, night, bugs, state, log);
  return {
    now,
    night,
    state,
    ...(holder === undefined ? {} : { holder }),
    span: orIfMissing(() => nightSpan(ledger, facts), { start: ms(night.startedAt), end: ms(facts.events.at(-1)?.at ?? night.startedAt), ended: state === "ended", kills: [], stops: [], restarts: [] }),
    ...(pause === undefined ? {} : { pause }),
    ...(current === undefined ? {} : { current }),
    counts: countStates(bugs),
    deferred: bugs.filter((bug) => bug.deferredUntil !== undefined && !FINAL_STATES.includes(bug.state)),
    ...(bank === undefined ? {} : { bank }),
    gate: gateRows(ledger, night, bugs),
    ...(backtestNight === undefined ? {} : { backtest: backtestView(ledger, backtestNight, step, processStart, pause) }),
    skeptic: skepticTotals(ledger, bugs),
    events: events.slice(-LAST_EVENTS),
    fromLog: log !== undefined,
    costMicros: costOf(facts.runs),
    backtestCostMicros: costOf(backtestRuns),
  };
}

/** The night's log: a demo keeps its `runs` beside its ledger, a real night in the working directory. */
function readNightLog(ledgerPath: string, nightId: string, runsDir = DEFAULT_RUNS_DIR): LogLine[] | undefined {
  const path = [join(dirname(ledgerPath), "runs"), runsDir].map((dir) => nightLogPath(nightId, dir)).find((file) => existsSync(file));
  return path === undefined ? undefined : readLogTail(path);
}

function pauseNow(ledger: Ledger, nightId: string, state: NightState, now: number): QuotaPause | undefined {
  const last = orIfMissing(() => listQuotaPauses(ledger, nightId), []).at(-1);
  if (last === undefined) {
    return undefined;
  }
  return last.endsNight ? (ms(last.resetsAt) > now ? last : undefined) : last.endedAt === undefined && state !== "ended" ? last : undefined;
}

const countStates = (bugs: readonly Bug[]) => Object.fromEntries(STATES.map((state) => [state, bugs.filter((bug) => bug.state === state).length])) as Record<BugState, number>;

/** The step a bug is at by the ledger alone: its gate round's, or the first step its checkpoint has not finished. */
function stepInLedger(ledger: Ledger, bug: Bug, processStart: number): Pick<CurrentBug, "step" | "since"> {
  const saved = inGateRound(bug) ? undefined : checkpointSavedAt(ledger, bug.nightId, bug.id);
  const started = noteOf<string>(ledger, bug, "started_at");
  const since = Math.max(processStart, ...[bug.updatedAt, saved, started].flatMap((at) => (at === undefined ? [] : [ms(at)])));
  if (inGateRound(bug)) {
    return { step: bug.state === "gate_failed" ? "fix" : "publish", since };
  }
  const done = (loadCheckpoint(ledger, bug.nightId, bug.id) as { completedNodeIds?: string[] } | undefined)?.completedNodeIds ?? [];
  return { step: STEP_NAMES.find((step) => !done.includes(step)) ?? "publish", since };
}

function withDetail(ledger: Ledger, current: CurrentBug): CurrentBug {
  return current.step === "challenge" ? { ...current, detail: challengeDetail(noteOf<SkepticNote>(ledger, current.bug, "skeptic")) } : current;
}

/** How far the Skeptic's challenge of a fix got, from its note (D56). */
export function challengeDetail(note: SkepticNote | undefined): string {
  if (note === undefined) {
    return "the Skeptic is writing tests against the fix";
  }
  if (note.sentBack === true && note.refixed !== true && note.done !== true) {
    return "a Skeptic test found a regression: the fix is back with the Fixer, once";
  }
  if (note.rejected === undefined && note.tests.some((test) => test.outcome === undefined)) {
    return `running ${note.tests.length} Skeptic test(s) without and with the fix`;
  }
  return skepticLine(note);
}

/**
 * The bug the work lane is on. The log says it exactly, since each step logs its start; without a log,
 * the ledger's last touched unfinished bug. A quota pause names the bug that waits for it.
 */
function currentBug(ledger: Ledger, bugs: readonly Bug[], step: RunningStep | "none" | undefined, processStart: number, pause: QuotaPause | undefined): CurrentBug | undefined {
  const open = bugs.filter((bug) => WORK_LANE_STATES.includes(bug.state) || bug.state === "gate_failed");
  const logged = typeof step === "object" ? open.find((bug) => bug.id === step.bugId) : undefined;
  if (logged !== undefined && typeof step === "object") {
    return withDetail(ledger, { bug: logged, step: step.step, since: ms(step.at) });
  }
  const paused = open.find((bug) => bug.id === pause?.bugId);
  if (paused !== undefined) {
    return withDetail(ledger, { bug: paused, ...stepInLedger(ledger, paused, processStart) });
  }
  if (step !== undefined) {
    return undefined;
  }
  const touched = open
    .filter((bug) => bug.deferredUntil === undefined && noteOf(ledger, bug, "started_at") !== undefined)
    .map((bug) => ({ bug, ...stepInLedger(ledger, bug, 0) }))
    .reduce<CurrentBug | undefined>((best, next) => (best === undefined || next.since > best.since ? next : best), undefined);
  return touched === undefined ? undefined : withDetail(ledger, { ...touched, since: Math.max(touched.since, processStart) });
}

function gateRows(ledger: Ledger, night: Night, bugs: readonly Bug[]): GateRow[] {
  const waiting = [...bugs.filter((bug) => GATE_LANE_STATES.includes(bug.state) || inGateRound(bug)), ...earlierBugsIn(ledger, night.id, GATE_LANE_STATES)];
  return waiting.map((bug) => ({ bug, round: bug.gateRounds + 1, earlier: bug.nightId !== night.id, ...gateWait(ledger, bug) }));
}

function gateWait(ledger: Ledger, bug: Bug): Pick<GateRow, "waitsFor" | "since"> {
  const since = ms(bug.updatedAt);
  if (bug.state !== "pr_open") {
    return { waitsFor: bug.state === "gate_passed" ? "gate comment" : bug.state === "gate_failed" ? "the Fixer" : "a new push", since };
  }
  // CI counts only for the PR's current head, never from an earlier round.
  const ci = noteOf<{ sha: string; at?: string }>(ledger, bug, "ci_passed");
  return ci !== undefined && ci.sha === noteOf<string>(ledger, bug, "head_sha") ? { waitsFor: "SonarQube gate", since: ci.at === undefined ? since : ms(ci.at) } : { waitsFor: "CI", since };
}

function bankView(ledger: Ledger, night: Night, bugs: readonly Bug[], state: NightState, log: readonly LogLine[] | undefined): BankView | undefined {
  const head = orIfMissing(() => bankHead(ledger, night.id), undefined);
  if (head === undefined) {
    return undefined;
  }
  const results = listBankResults(ledger, night.id, head);
  const checked = new Set(results.map((result) => result.bugId));
  const bisected = new Set(listBankFixes(ledger, night.id).map((fix) => fix.bugId));
  const count = (status: BankStatus) => results.filter((result) => result.status === status).length;
  // New bugs are queued right after the rerun, so an empty queue means it is still going on.
  const running = state === "running" && ((log === undefined ? undefined : bankRerunInLog(log)) ?? bugs.length === 0);
  return {
    head,
    running,
    checked: results.length,
    // A test banked tonight, after the rerun, is not part of it.
    total: listBank(ledger, night.target).filter((entry) => checked.has(entry.bugId) || entry.nightId !== night.id).length,
    counts: { still_broken: count("still_broken"), fixed_upstream: count("fixed_upstream"), changed: count("changed"), cant_tell: count("cant_tell") },
    toBisect: results.filter((result) => result.status === "fixed_upstream" && !bisected.has(result.bugId)).length,
  };
}

/** The backtest night at work: this one, or the one that fills this live night, once this process has opened it. */
function backtestOf(ledger: Ledger, night: Night, state: NightState, processStart: number): Night | undefined {
  if (state !== "running") {
    return undefined;
  }
  if (isBacktest(night)) {
    return night;
  }
  const filler = currentNight(ledger, backtestTarget(night.target));
  const opened = filler === undefined ? undefined : eventsOf(ledger, filler.id).at(-1);
  return opened !== undefined && ms(opened.at) >= processStart ? filler : undefined;
}

function backtestView(ledger: Ledger, night: Night, step: RunningStep | "none" | undefined, processStart: number, pause: QuotaPause | undefined): BacktestView {
  const bugs = listBugs(ledger, night.id);
  const scores = new Map(bugs.map((bug) => [bug.id, noteOf<Score>(ledger, bug, "score")]));
  const scored = [...scores.values()].filter((score) => score !== undefined);
  const current = backtestBug(ledger, bugs.filter((bug) => scores.get(bug.id) === undefined), step, processStart, pause);
  return {
    nightId: night.id,
    scored: scored.length,
    total: bugs.length,
    matches: scored.filter((score) => score.verdict === "matches maintainers").length,
    ...(current === undefined ? {} : { current }),
  };
}

function backtestBug(ledger: Ledger, unscored: readonly Bug[], step: RunningStep | "none" | undefined, processStart: number, pause: QuotaPause | undefined): CurrentBug | undefined {
  if (typeof step === "object") {
    const bug = unscored.find((b) => b.id === step.bugId);
    return bug === undefined ? undefined : { bug, step: step.step, since: ms(step.at) };
  }
  // Between steps: the bug's environment is being built, or the hidden scorer runs. Bugs run in queue order.
  const bug = unscored.find((b) => (pause?.bugId === undefined ? noteOf(ledger, b, "started_at") !== undefined : b.id === pause.bugId));
  if (bug === undefined) {
    return undefined;
  }
  const at = stepInLedger(ledger, bug, processStart);
  if (bug.state === "fixed" || bug.state === "stopped") {
    return { bug, step: "score", since: at.since };
  }
  return { bug, step: step === "none" && pause === undefined ? "setup" : at.step, since: at.since };
}

function skepticTotals(ledger: Ledger, bugs: readonly Bug[]): SkepticTotals {
  const notes = bugs.flatMap((bug) => noteOf<SkepticNote>(ledger, bug, "skeptic") ?? []).filter((note) => note.skipped === undefined);
  const sum = (of: (note: SkepticNote) => number) => notes.reduce((total, note) => total + of(note), 0);
  return {
    challenged: notes.length,
    sentBack: sum((note) => (note.sentBack === true ? 1 : 0)),
    kept: sum((note) => (note.keptSha === undefined ? 0 : keptTests(note).length)),
    gaps: sum((note) => tally(note).gaps),
  };
}
