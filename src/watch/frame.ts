import { MAX_GATE_ROUNDS, STATES } from "../bug/states.js";
import { STEP_NAMES, type StepName } from "../omega/bug-workflow.js";
import { duration, openStop, usd } from "../report/facts.js";
import { LAST_EVENTS, type BacktestView, type BankView, type CurrentBug, type GateRow, type Snapshot } from "./snapshot.js";
import { clean, fit, wrapParts } from "./text.js";

type Style = "title" | "good" | "warn" | "bad" | "dim";

/** One line of the frame. Its words say everything; the colour only repeats it. */
interface Line {
  text: string;
  style?: Style;
}

export interface FrameSize {
  width: number;
  /** The terminal's height; unset means no limit. */
  height?: number;
  colour: boolean;
}

/** The least width a frame is drawn for. */
const MIN_WIDTH = 20;
/** How many PRs the gate lane lists. */
const MAX_GATE_ROWS = 6;
const INDENT = "  ";

const SGR: Readonly<Record<Style, string>> = { title: "1", good: "32", warn: "33", bad: "31", dim: "2" };
const paint = ({ text, style }: Line, colour: boolean) => (colour && style !== undefined && text !== "" ? `\x1b[${SGR[style]}m${text}\x1b[0m` : text);

const two = (n: number) => String(n).padStart(2, "0");
/** `07:00`, on this machine's clock, like `--until`. */
export function hhmm(at: number | string): string {
  const date = new Date(at);
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}
const hhmmss = (at: string) => `${hhmm(at)}:${two(new Date(at).getSeconds())}`;

function zone(now: number): string {
  const offset = -new Date(now).getTimezoneOffset();
  const abs = Math.abs(offset);
  return `UTC${offset < 0 ? "-" : "+"}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

const parts = (texts: readonly string[], width: number, style?: Style): Line[] =>
  wrapParts(texts, width - INDENT.length).map((text) => ({ text: `${INDENT}${text}`, ...(style === undefined ? {} : { style }) }));

const line = (text: string, style?: Style): Line => ({ text: `${INDENT}${text}`, ...(style === undefined ? {} : { style }) });

function header(s: Snapshot, width: number): Line[] {
  return [{ text: `HINDSIGHT NIGHT WATCH · ${clean(s.night.id)}`, style: "title" }, stateLine(s), ...parts(timeParts(s), width), ...quotaLines(s, width)];
}

function stateLine(s: Snapshot): Line {
  if (s.state === "running") {
    return line(`Running (pid ${s.holder?.pid ?? "unknown"})`, "good");
  }
  const other = s.holder === undefined ? "" : `; a night process is running or starting (pid ${s.holder.pid})`;
  if (s.state === "ended") {
    return line(`Ended at ${hhmm(s.span.end)}${other}`, "title");
  }
  const next = other === "" ? "; the same command resumes it" : other;
  const stop = openStop(s.span);
  return stop === undefined
    ? line(`Not running: its last process was killed${next}`, "bad")
    : line(`Stopped by ${clean(stop.signal)} at ${hhmm(stop.at)}${next}`, "warn");
}

function timeParts(s: Snapshot): string[] {
  const elapsed = `Elapsed ${duration((s.state === "ended" ? s.span.end : s.now) - s.span.start)}`;
  if (s.night.deadline === undefined) {
    return [elapsed, "no deadline (--until)"];
  }
  const deadline = Date.parse(s.night.deadline);
  if (s.state === "ended") {
    return [elapsed, `deadline was ${hhmm(deadline)}`];
  }
  return [elapsed, deadline > s.now ? `${duration(deadline - s.now)} left until ${hhmm(deadline)}` : `past its deadline, ${hhmm(deadline)}`];
}

function quotaLines(s: Snapshot, width: number): Line[] {
  const { pause } = s;
  if (pause === undefined) {
    return s.state === "running" ? [line("Model quota: working")] : [];
  }
  if (pause.endsNight) {
    return parts([`Model quota: used up; it resets at ${hhmm(pause.resetsAt)}`, "that ended the night"], width, "warn");
  }
  const left = Date.parse(pause.resumeAt) - s.now;
  return [line(`Model quota: paused until ${hhmm(pause.resumeAt)}${left > 0 ? ` (${duration(left)} left)` : ", about to resume"}`, "warn")];
}

const WHAT: Readonly<Record<CurrentBug["step"], string>> = {
  ...(Object.fromEntries(STEP_NAMES.map((name, i) => [name, `${name} (step ${i + 1} of ${STEP_NAMES.length})`])) as Record<StepName, string>),
  setup: "setting up its workspace",
  score: "hidden scorer",
};

function workLane(s: Snapshot): Line[] {
  const { current } = s;
  if (s.backtest?.nightId === s.night.id) {
    return [line("A backtest night: its bugs are in the backtest lane", "dim")];
  }
  if (current === undefined) {
    return [line(s.bank?.running === true ? "Waiting for the bug bank's rerun" : "Idle", "dim")];
  }
  const { bug, step, since, detail } = current;
  const round = bug.gateRounds > 0 || bug.state === "gate_failed" ? `, gate round ${Math.min(bug.gateRounds + (bug.state === "gate_failed" ? 2 : 1), MAX_GATE_ROUNDS)}` : "";
  const how = s.state === "down" ? "interrupted" : s.pause === undefined ? `for ${duration(s.now - since)}` : "waits for the model quota";
  return [
    line(`${clean(bug.id)}  ${WHAT[step]}${round}, ${how}`, s.state === "running" && s.pause === undefined ? "good" : "warn"),
    line(clean(bug.title), "dim"),
    ...(detail === undefined ? [] : [line(clean(detail))]),
  ];
}

function queue(s: Snapshot, width: number): Line[] {
  const waits = s.deferred.map((bug) => Date.parse(bug.deferredUntil as string));
  const deferred = waits.length === 0 ? [] : [`${waits.length} deferred, the next until ${hhmm(Math.min(...waits))}`];
  return parts([...STATES.map((state) => `${state} ${s.counts[state]}`), ...deferred], width);
}

function skeptic(s: Snapshot, width: number): Line[] {
  const { challenged, sentBack, kept, gaps } = s.skeptic;
  return challenged === 0 ? [] : parts([`Skeptic: ${challenged} fix(es) challenged`, `${sentBack} sent back`, `${kept} test(s) kept as proof`, `${gaps} gap(s)`], width);
}

function bankLane(bank: BankView, width: number): Line[] {
  const at = `at upstream ${bank.head.slice(0, 12)}`;
  const stage = !bank.running
    ? `Rerun done: ${bank.checked} of ${bank.total} test(s) ${at}`
    : bank.checked < bank.total
      ? `Rerunning: ${bank.checked} of ${bank.total} test(s) ${at}`
      : `Rerun: all ${bank.total} test(s) ${at}; finding ${bank.toBisect} fixing commit(s)`;
  const { still_broken, fixed_upstream, changed, cant_tell } = bank.counts;
  return [line(stage, bank.running ? "good" : undefined), ...parts([`${still_broken} still broken`, `${fixed_upstream} fixed upstream`, `${changed} changed`, `${cant_tell} can't tell`], width)];
}

function gateLane(rows: readonly GateRow[], now: number): Line[] {
  if (rows.length === 0) {
    return [line("No PR is waiting", "dim")];
  }
  const shown = rows.slice(0, MAX_GATE_ROWS).map((row) => {
    const pr = row.bug.prNumber === undefined ? "no PR" : `PR #${row.bug.prNumber}`;
    const what = `waits for ${row.waitsFor}, round ${row.round} of ${MAX_GATE_ROUNDS}, ${duration(now - row.since)}`;
    return line(`${pr}  ${clean(row.bug.id)}  ${what}${row.earlier ? " (earlier night)" : ""}`, row.waitsFor === "the Fixer" ? "warn" : undefined);
  });
  return rows.length > MAX_GATE_ROWS ? [...shown, line(`and ${rows.length - MAX_GATE_ROWS} more`, "dim")] : shown;
}

function backtestLane(backtest: BacktestView, s: Snapshot): Line[] {
  const { current } = backtest;
  const tally = line(`${backtest.scored} of ${backtest.total} past bug(s) scored, ${backtest.matches} match the maintainers' tests`);
  if (current === undefined) {
    return [tally, line("Between bugs", "dim")];
  }
  const how = s.pause === undefined ? `for ${duration(s.now - current.since)}` : "waits for the model quota";
  return [tally, line(`${clean(current.bug.id)}  ${WHAT[current.step]}, ${how}`, s.pause === undefined ? "good" : "warn")];
}

function footer(s: Snapshot, width: number): Line[] {
  const kills = s.span.kills.length + (s.state === "down" && openStop(s.span) === undefined ? 1 : 0);
  const resumes = s.span.kills.length + s.span.stops.filter((stop) => stop.resumedAt !== undefined).length + s.span.restarts.length;
  const backtest = s.backtestCostMicros === 0 ? [] : [`backtest est. ${usd(s.backtestCostMicros)}`];
  return wrapParts([`Kills ${kills}`, `resumes ${resumes}`, `cost so far est. ${usd(s.costMicros)}`, ...backtest], width).map((text) => ({ text, style: "title" }));
}

/** One frame: at most `width` columns and, when given, `height` lines. */
export function renderFrame(s: Snapshot, size: FrameSize): string[] {
  const width = Math.max(MIN_WIDTH, size.width);
  const sections: Line[][] = [
    header(s, width),
    [{ text: "WORK LANE", style: "title" }, ...workLane(s), ...skeptic(s, width)],
    [{ text: `QUEUE: ${STATES.reduce((sum, state) => sum + s.counts[state], 0)} bug(s)`, style: "title" }, ...queue(s, width)],
    ...(s.bank === undefined ? [] : [[{ text: "BUG BANK", style: "title" } as Line, ...bankLane(s.bank, width)]]),
    [{ text: "GATE LANE", style: "title" }, ...gateLane(s.gate, s.now)],
    ...(s.backtest === undefined ? [] : [[{ text: `BACKTEST LANE: ${clean(s.backtest.nightId)}`, style: "title" } as Line, ...backtestLane(s.backtest, s)]]),
  ];
  const heading: Line = { text: `${s.fromLog ? `LAST ${LAST_EVENTS} LOG EVENTS` : `LAST ${LAST_EVENTS} STATE CHANGES, no log file found`} (local time, ${zone(s.now)})`, style: "title" };
  const events = s.events.map((event) => line(`${hhmmss(event.at)} ${clean(event.scope)} ${clean(event.message)}`));
  const fitted = fitHeight(sections, heading, events.length === 0 ? [line("None yet", "dim")] : events, footer(s, width), size.height);
  return fitted.map(({ text, style }) => paint({ text: fit(text, width), ...(style === undefined ? {} : { style }) }, size.colour));
}

/** Fits a short terminal by dropping the blank lines, then the oldest events, then the end of the lanes; the footer stays. */
function fitHeight(sections: readonly Line[][], heading: Line, events: readonly Line[], foot: readonly Line[], height = Infinity): Line[] {
  const blank: Line = { text: "" };
  const spaced = [...sections.flatMap((section) => [...section, blank]), heading, ...events, blank, ...foot];
  if (spaced.length <= height) {
    return spaced;
  }
  const lanes = sections.flat();
  const room = height - lanes.length - foot.length - 1;
  if (room >= 1) {
    return [...lanes, heading, ...events.slice(-room), ...foot];
  }
  return [...lanes.slice(0, Math.max(0, height - foot.length)), ...foot].slice(-height);
}

/** The frame when there is no night to show. */
export function renderNotice(message: string, size: FrameSize): string[] {
  const width = Math.max(MIN_WIDTH, size.width);
  return [paint({ text: "HINDSIGHT NIGHT WATCH", style: "title" }, size.colour), ...clean(message).split("; ").map((text) => fit(`${INDENT}${text}`, width))];
}
