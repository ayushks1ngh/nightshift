import type { BugState } from "../bug/states.js";
import {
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

/** A process that died, and the resume after it. */
export interface Kill {
  /** The last record the dead process left: it died some time after this. */
  after: number;
  resumedAt: number;
}

/** When the night ran, from its process events and records. */
export interface NightSpan {
  start: number;
  /** The last clean end; without one, the last record in the ledger. */
  end: number;
  /** False when the last process has not recorded an end: still running, or killed. */
  ended: boolean;
  kills: Kill[];
  /** Restarts after a clean end. */
  restarts: number[];
}

export function nightSpan(ledger: Ledger, facts: Facts): NightSpan {
  const processes = listNightEvents(ledger, facts.night.id).map((e) => ({ kind: e.kind, at: Date.parse(e.at) }));
  const pauses = listQuotaPauses(ledger, facts.night.id).flatMap((p) => [p.at, ...(p.endedAt === undefined ? [] : [p.endedAt])]);
  const start = Date.parse(facts.night.startedAt);
  const work = [facts.night.startedAt, ...facts.events.map((e) => e.at), ...facts.runs.map((r) => r.at), ...pauses].map((at) => Date.parse(at));
  const kills: Kill[] = [];
  const restarts: number[] = [];
  processes.forEach((event, i) => {
    const before = processes[i - 1];
    if (event.kind !== "resume" || before === undefined) {
      return;
    }
    if (before.kind === "end") {
      restarts.push(event.at);
    } else {
      kills.push({ after: Math.max(before.at, ...work.filter((at) => at <= event.at)), resumedAt: event.at });
    }
  });
  const last = processes.at(-1);
  const ended = last?.kind === "end";
  return { start, end: ended ? last.at : Math.max(...work, ...processes.map((e) => e.at)), ended, kills, restarts };
}
