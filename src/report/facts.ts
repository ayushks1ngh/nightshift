import type { BugState } from "../bug/states.js";
import {
  fillerRecordTimes,
  getNight,
  getNote,
  listBugs,
  listEvents,
  listNightEvents,
  listQuotaPauses,
  listTirionRuns,
  type Bug,
  type BugEvent,
  type Ledger,
  type Night,
  type NoteKey,
  type TirionRunRecord,
} from "../ledger/index.js";

/** A night's records, read once for a report. */
export interface Facts {
  night: Night;
  bugs: Bug[];
  events: BugEvent[];
  runs: TirionRunRecord[];
}

export function loadFacts(ledger: Ledger, nightId: string): Facts {
  const night = getNight(ledger, nightId);
  if (night === undefined) {
    throw new Error(`night ${nightId} is not in the ledger`);
  }
  return { night, bugs: listBugs(ledger, nightId), events: listEvents(ledger, nightId), runs: listTirionRuns(ledger, nightId) };
}

export const note = <T>(ledger: Ledger, night: Night, bugId: string, key: NoteKey) => getNote<T>(ledger, night.id, bugId, key);
export const reached = (facts: Facts, bugId: string, state: BugState) => facts.events.some((e) => e.bugId === bugId && e.to === state);
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
export const usd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;
export const costOf = (runs: readonly TirionRunRecord[]) => runs.reduce((sum, run) => sum + run.costUsdMicros, 0);

/** `1h 02m`, `12m 05s` or `40s`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  if (h > 0) {
    return `${h}h ${two(m)}m`;
  }
  return m > 0 ? `${m}m ${two(s)}s` : `${s}s`;
}

/** `23:05`, in UTC like every time in the ledger. */
export const clockTime = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** When the bug's work started: the night runner's note, else its first record; undefined when it never did. */
export function startedMs(ledger: Ledger, facts: Facts, bugId: string): number | undefined {
  const started = note<string>(ledger, facts.night, bugId, "started_at");
  if (started !== undefined) {
    return Date.parse(started);
  }
  const times = recordTimes(facts, bugId);
  return times.length === 0 ? undefined : Math.min(...times);
}

const recordTimes = (facts: Facts, bugId: string) => [...facts.events, ...facts.runs].filter((r) => r.bugId === bugId).map((r) => Date.parse(r.at));

/** From the bug's first step to its last record in the ledger. */
export function wallTimeMs(ledger: Ledger, facts: Facts, bugId: string): number {
  const times = recordTimes(facts, bugId);
  return times.length === 0 ? 0 : Math.max(...times) - (startedMs(ledger, facts, bugId) as number);
}

/** A process that died with no record, and the resume after it. */
export interface Kill {
  /** The last record the dead process left: it died some time after this. */
  after: number;
  resumedAt: number;
}

/** A process a person or a supervisor stopped with a signal: it recorded the stop before it exited (D61). */
export interface Stop {
  signal: string;
  at: number;
  /** Undefined while no process has resumed the night. */
  resumedAt?: number;
}

/** `stopped by SIGINT, resumed 19:02`. */
export const stopWords = ({ signal, resumedAt }: Stop) =>
  `stopped by ${signal}, ${resumedAt === undefined ? "not resumed yet" : `resumed ${clockTime(resumedAt)}`}`;

/** When the night ran, from its process events and records. */
export interface NightSpan {
  start: number;
  /** The last clean end; without one, the last record in the ledger, its backtest lane's included. */
  end: number;
  /** False when the last process has not recorded an end: still running, stopped by a signal, or killed. */
  ended: boolean;
  kills: Kill[];
  stops: Stop[];
  /** Restarts after a clean end. */
  restarts: number[];
}

export function nightSpan(ledger: Ledger, facts: Facts): NightSpan {
  const processes = listNightEvents(ledger, facts.night.id).map((e) => ({ ...e, at: Date.parse(e.at) }));
  const pauses = listQuotaPauses(ledger, facts.night.id).flatMap((p) => [p.at, ...(p.endedAt === undefined ? [] : [p.endedAt])]);
  const start = Date.parse(facts.night.startedAt);
  const filler = fillerRecordTimes(ledger, facts.night.target, facts.night.startedAt);
  const work = [facts.night.startedAt, ...facts.events.map((e) => e.at), ...facts.runs.map((r) => r.at), ...pauses, ...filler].map((at) => Date.parse(at));
  const kills: Kill[] = [];
  const stops: Stop[] = [];
  const restarts: number[] = [];
  processes.forEach((event, i) => {
    const before = processes[i - 1];
    if (event.kind === "stopped") {
      const next = processes[i + 1];
      stops.push({ signal: event.signal ?? "a signal", at: event.at, ...(next === undefined ? {} : { resumedAt: next.at }) });
    }
    if (event.kind !== "resume" || before === undefined) {
      return;
    }
    if (before.kind === "end") {
      restarts.push(event.at);
    } else if (before.kind !== "stopped") {
      kills.push({ after: Math.max(before.at, ...work.filter((at) => at <= event.at)), resumedAt: event.at });
    }
  });
  const last = processes.at(-1);
  const ended = last?.kind === "end";
  return { start, end: ended ? last.at : Math.max(...work, ...processes.map((e) => e.at)), ended, kills, stops, restarts };
}

/** The stop that nobody has resumed the night after, when it is stopped now. */
export function openStop({ stops }: NightSpan): Stop | undefined {
  const last = stops.at(-1);
  return last?.resumedAt === undefined ? last : undefined;
}

/** Why a night has no clean end yet, for both reports. */
export function notEnded(span: NightSpan): string {
  const stop = openStop(span);
  return stop === undefined
    ? "not ended cleanly yet (still running, or the last run was killed)"
    : `not ended yet: stopped by ${stop.signal} at ${new Date(stop.at).toISOString()}, not resumed yet`;
}
