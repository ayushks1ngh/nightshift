import type { BugState } from "../bug/states.js";
import type { ScoreVerdict } from "../backtest/scorer.js";
import { listQuotaPauses, type Bug, type Ledger } from "../ledger/index.js";
import type { BacktestLane, PastBug } from "./backtest-lane.js";
import { clockTime, duration, oneLine, startedMs, stopWords, type Facts, type NightSpan } from "./facts.js";
import { html, type Html } from "./html.js";

/**
 * The steps of the picture. Each has a letter and a pattern as well as a colour, so none is told by
 * colour alone. Every colour holds white text at 4.5:1 and stands out from both page backgrounds at 3:1.
 */
export const STEPS = {
  triage: { name: "Triage", letter: "T", colour: "#2563eb", pattern: undefined },
  reproduce: { name: "Reproduce", letter: "R", colour: "#7c4dbe", pattern: "M0 0L8 8" },
  verify: { name: "Verify", letter: "V", colour: "#0f766e", pattern: "M4 0V8" },
  locate: { name: "Locate", letter: "L", colour: "#8f5e00", pattern: "M0 4H8" },
  fix: { name: "Fix", letter: "F", colour: "#b04a10", pattern: "M0 8L8 0" },
  publish: { name: "Challenge and publish", letter: "C", colour: "#c0267e", pattern: "M4 0V8M0 4H8" },
  gate: { name: "CI and gate", letter: "G", colour: "#5f6b7a", pattern: "M0 0L8 8M0 8L8 0" },
} as const;

type StepKind = keyof typeof STEPS;

/** The step a bug is on in each state, and what the picture calls it. */
const STEP_OF: Readonly<Partial<Record<BugState, readonly [StepKind, string]>>> = {
  queued: ["triage", "triage"],
  triaged: ["reproduce", "reproduce"],
  reproduced: ["verify", "verify"],
  verified: ["fix", "locate, then fix"],
  located: ["fix", "fix"],
  fixed: ["publish", "challenge and publish"],
  pr_open: ["gate", "CI and gate"],
  gate_passed: ["gate", "gate comment"],
  gate_failed: ["fix", "fix after a failed gate"],
};

interface Segment {
  kind: StepKind;
  what: string;
  from: number;
  to: number;
}

/** One bug's line in the picture and in its table. */
interface Row {
  bug: Bug;
  segments: Segment[];
  /** What stands in for the steps when there are none. */
  none: string;
  /** The mark after the last step. */
  mark?: string;
  /** How the bug ended, in the table's last column. */
  result: string;
}

type Window = Pick<NightSpan, "start" | "end">;

/**
 * A bug's steps, each from one ledger record to the next, so any wait inside a step is part of it. A
 * past bug has no history to search, so its Fixer starts right after the Verifier.
 */
function segmentsOf(ledger: Ledger, facts: Facts, bug: Bug, { start, end }: Window, past = false): Segment[] {
  const started = startedMs(ledger, facts, bug.id);
  const segments: Segment[] = [];
  if (started === undefined) {
    return segments;
  }
  let from = started;
  const stepOf = (state: BugState, next?: BugState): readonly [StepKind, string] | undefined => {
    if (state === "verified" && past) {
      return ["fix", "fix"];
    }
    return state === "verified" && next === "located" ? ["locate", "locate"] : STEP_OF[state];
  };
  const add = (state: BugState, to: number, next?: BugState) => {
    const step = stepOf(state, next);
    // Another night may work on the same bug before or after; the picture is of this night only.
    if (step !== undefined && from <= end && to >= start) {
      segments.push({ kind: step[0], what: step[1], from: Math.max(from, start), to: Math.min(to, end) });
    }
    from = to;
  };
  for (const event of facts.events.filter((e) => e.bugId === bug.id)) {
    add(event.from, Date.parse(event.at), event.to);
  }
  if (bug.state === "pr_open") {
    add(bug.state, end);
  } else {
    const last = facts.runs.filter((r) => r.bugId === bug.id).at(-1);
    if (last !== undefined && Date.parse(last.at) > from) {
      add(bug.state, Date.parse(last.at));
    }
  }
  return segments;
}

const END_MARKS: Readonly<Partial<Record<BugState, string>>> = { ready_for_review: "✓", stopped: "×" };

function liveRow(ledger: Ledger, facts: Facts, bug: Bug, window: Window): Row {
  return { bug, segments: segmentsOf(ledger, facts, bug, window), none: "not reached", mark: END_MARKS[bug.state], result: bug.state };
}

function pastRow(ledger: Ledger, { facts, bug, score }: PastBug, window: Window): Row {
  const stopped = facts.events.some((e) => e.bugId === bug.id && e.to === "stopped" && Date.parse(e.at) <= window.end);
  return { bug, segments: segmentsOf(ledger, facts, bug, window, true), none: "started", ...pastResult(score?.verdict, stopped) };
}

function pastResult(verdict: ScoreVerdict | undefined, stopped: boolean): Pick<Row, "mark" | "result"> {
  if (verdict === "matches maintainers") {
    return { mark: "✓", result: "✓ matches maintainers" };
  }
  if (verdict === "differs") {
    return { mark: "≠", result: "≠ differs" };
  }
  if (stopped) {
    return { mark: "×", result: "× stopped" };
  }
  return verdict === undefined ? { result: "not scored yet" } : { mark: "?", result: `? no answer from the scorer: ${verdict}` };
}

const BACKTEST_HEADING = "Backtest lane (past bugs, hidden scorer)";

const WIDTH = 860;
const LEFT = 150;
const RIGHT = 24;
const ROW = 26;
const BAR = 16;
const LANE = 17;
/** The most one character of a 12px label takes, on average, in the system fonts. */
const CHAR = 7.6;
const MIN = 60_000;

interface Label {
  x: number;
  text: string;
  css: string;
}

/** Puts each label at its mark, in the first lane where it overlaps no other, inside the picture. */
export function placeLabels(labels: readonly Label[]): (Label & { lane: number })[] {
  const laneEnds: number[] = [];
  return [...labels]
    .sort((a, b) => a.x - b.x)
    .map((label) => {
      const width = label.text.length * CHAR;
      const x = Math.max(0, Math.min(label.x, WIDTH - width));
      const free = laneEnds.findIndex((laneEnd) => laneEnd + 8 <= x);
      const lane = free === -1 ? laneEnds.length : free;
      laneEnds[lane] = x + width;
      return { ...label, x, lane };
    });
}

/** Times for the axis: at most 9, on round minutes or hours. */
export function ticks(start: number, end: number): number[] {
  let step = [1, 5, 15, 30, 60, 120, 240].map((m) => m * MIN).find((s) => (end - start) / s <= 8) ?? 480 * MIN;
  while ((end - start) / step > 8) {
    step *= 2;
  }
  const first = Math.ceil(start / step) * step;
  return Array.from({ length: Math.floor((end - first) / step) + 1 }, (_, i) => first + i * step);
}

const n = (value: number) => Number(value.toFixed(1));

function swatch(kind: StepKind, x: number, y: number, width: number, height: number): Html {
  const { colour, pattern } = STEPS[kind];
  const at = html`x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${height}"`;
  return html`<rect ${at} fill="${colour}"/>${pattern === undefined ? undefined : html`<rect ${at} fill="url(#p-${kind})"/>`}`;
}

/** Room a letter needs, on a plain patch so the pattern never crosses it. */
const LETTER_ROOM = 16;

function bar(segment: Segment, x: (at: number) => number, y: number): Html {
  const { letter, colour } = STEPS[segment.kind];
  const [left, width] = [x(segment.from), Math.max(2, x(segment.to) - x(segment.from) - 1)];
  const middle = left + width / 2;
  const letterMark =
    width < LETTER_ROOM
      ? undefined
      : html`<rect x="${n(middle - 6)}" y="${y}" width="12" height="${BAR}" fill="${colour}"/><text class="on-bar" x="${n(middle)}" y="${y + 12}">${letter}</text>`;
  const tip = `${segment.what}, ${clockTime(segment.from)} to ${clockTime(segment.to)} UTC (${duration(segment.to - segment.from)})`;
  return html`<g><title>${tip}</title>${swatch(segment.kind, left, y, width, BAR)}${letterMark}</g>`;
}

const PATTERNS = html`<defs>${(Object.keys(STEPS) as StepKind[]).map((kind) => {
  const { pattern } = STEPS[kind];
  return pattern === undefined
    ? undefined
    : html`<pattern id="p-${kind}" width="8" height="8" patternUnits="userSpaceOnUse"><path d="${pattern}" stroke="#ffffff" stroke-opacity="0.45" stroke-width="1.5"/></pattern>`;
})}<pattern id="p-pause" width="7" height="7" patternUnits="userSpaceOnUse"><path class="hatch" d="M0 7L7 0"/></pattern></defs>`;

const legend = html`<ul class="legend">${(Object.keys(STEPS) as StepKind[]).map(
  (kind) => html`<li><svg width="22" height="16" aria-hidden="true">${swatch(kind, 0, 0, 22, 16)}<rect x="5" y="0" width="12" height="16" fill="${STEPS[kind].colour}"/><text class="on-bar" x="11" y="12">${STEPS[kind].letter}</text></svg> ${STEPS[kind].name}</li>`,
)}</ul>`;

const tableRow = ({ bug, segments, none, result }: Row): Html =>
  html`<tr><th scope="row">${bug.id}</th><td>${segments.length === 0 ? none : segments.map((s) => `${s.what} ${clockTime(s.from)}–${clockTime(s.to)}`).join(", ")}</td><td>${result}</td></tr>`;

function table(rows: readonly Row[], past: readonly Row[], couldNotRun: readonly Bug[]): Html {
  const notDrawn =
    couldNotRun.length === 0
      ? undefined
      : html`<tr><th scope="row">${couldNotRun.length} not drawn</th><td>${couldNotRun.map((bug) => bug.id).join(", ")}</td><td>the suite could not run at the base</td></tr>`;
  const backtest =
    past.length + couldNotRun.length === 0
      ? undefined
      : html`<tbody><tr><th class="group" colspan="3" scope="rowgroup">${BACKTEST_HEADING}</th></tr>${past.map(tableRow)}${notDrawn}</tbody>`;
  return html`<details><summary>The same picture as a table</summary><table><thead><tr><th>Bug</th><th>Steps (UTC)</th><th>State now</th></tr></thead><tbody>${rows.map(tableRow)}</tbody>${backtest}</table></details>`;
}

/** What the picture's marks and lines mean, with the parts this night has. */
function caption(span: NightSpan, past: readonly Row[], couldNotRun: readonly Bug[]): Html {
  const stops = span.stops.length === 0 ? "" : " The broken dark line is a stop on purpose, by a signal, at the time the night recorded.";
  const unanswered = past.some((row) => row.mark === "?") ? ", ? means the scorer could not tell" : "";
  const backtest =
    past.length === 0
      ? undefined
      : html`\n<p class="small">In the backtest lane, ✓ matches the maintainers' tests, ≠ differs from them, × is stopped${unanswered}. The hidden scorer's own run, after a bug's last step, is not drawn.</p>`;
  const n = couldNotRun.length;
  const notDrawn =
    n === 0
      ? undefined
      : html`\n<p class="small">${n} more past ${n === 1 ? "bug is" : "bugs are"} not drawn: the test suite could not run at the base commit, so no agent worked on ${n === 1 ? "it" : "them"}.</p>`;
  return html`<p class="small">Times are UTC. A segment runs from one ledger record to the next, so waits inside a step count, and none is drawn thinner than 2 pixels. ✓ is ready for review, × is stopped. The ledger cannot see the moment of a kill: the red line is the last record before it, the dashed green line is the resume.${stops}</p>${backtest}${notDrawn}`;
}

/**
 * The night as an inline SVG: one row per bug, then the past bugs the backtest lane worked on, with
 * quota pauses as bands, and kills, stops on purpose and resumes as lines.
 */
export function timeline(ledger: Ledger, facts: Facts, span: NightSpan, lane: BacktestLane): Html {
  const pauses = listQuotaPauses(ledger, facts.night.id)
    .filter((pause) => !pause.endsNight)
    .map((pause) => ({ from: Date.parse(pause.at), to: Date.parse(pause.endedAt ?? pause.resumeAt), open: pause.endedAt === undefined }));
  const rows = facts.bugs.map((bug) => liveRow(ledger, facts, bug, span));
  const past = lane.worked.map((bug) => pastRow(ledger, bug, span));
  const { start } = span;
  // An open pause may outlast the last record; an instant night still needs a width.
  const end = Math.max(span.end, start + MIN, ...pauses.map((pause) => pause.to));
  if (rows.length + past.length + lane.couldNotRun.length + pauses.length + span.kills.length + span.stops.length + span.restarts.length === 0) {
    return html`<p>No bug was worked on, so there is nothing to draw.</p>`;
  }
  const x = (at: number) => LEFT + ((at - start) / (end - start)) * (WIDTH - LEFT - RIGHT);

  const labels = placeLabels([
    ...pauses.map((p) => ({ x: x(p.from), css: "l-pause", text: `▨ quota pause ${clockTime(p.from)}–${clockTime(p.to)}${p.open ? " (planned)" : ""}` })),
    ...span.kills.flatMap((k) => [
      { x: x(k.after), css: "l-kill", text: `✕ killed after ${clockTime(k.after)}` },
      { x: x(k.resumedAt), css: "l-resume", text: `▶ resumed ${clockTime(k.resumedAt)}` },
    ]),
    ...span.stops.map((stop) => ({ x: x(stop.at), css: "l-stop", text: `■ ${stopWords(stop)}` })),
    ...span.restarts.map((at) => ({ x: x(at), css: "l-resume", text: `▶ resumed ${clockTime(at)}` })),
  ]);
  const top = Math.max(0, ...labels.map((label) => label.lane + 1)) * LANE + 8;
  // The backtest lane's heading takes a row of its own.
  const drawn: (Row | undefined)[] = past.length === 0 ? rows : [...rows, undefined, ...past];
  const bottom = top + drawn.length * ROW + 6;
  const rowTop = (i: number) => top + i * ROW + (ROW - BAR) / 2;
  const line = (at: number, css: string) => html`<line class="${css}" x1="${n(x(at))}" x2="${n(x(at))}" y1="${top - 4}" y2="${bottom}"/>`;

  const resumes = [...span.kills.map((k) => k.resumedAt), ...span.stops.flatMap((s) => s.resumedAt ?? []), ...span.restarts];
  const description =
    `${clockTime(start)} to ${clockTime(end)} UTC, one row per bug (${rows.length})${past.length === 0 ? "" : `, then the backtest lane's past bugs (${past.length})`}. ` +
    `Quota pauses: ${pauses.length}. Kills: ${span.kills.length}. Stops on purpose: ${span.stops.length}. Resumes: ${resumes.length}. The table below lists each bug's steps.`;
  const svg = html`<svg class="night" viewBox="0 0 ${WIDTH} ${bottom + 22}" role="img" aria-labelledby="tl-title tl-desc">
<title id="tl-title">Timeline of the night</title><desc id="tl-desc">${description}</desc>${PATTERNS}
${ticks(start, end).map((at) => html`<line class="grid" x1="${n(x(at))}" x2="${n(x(at))}" y1="${top - 4}" y2="${bottom}"/><text class="axis" x="${n(x(at))}" y="${bottom + 15}">${clockTime(at)}</text>`)}
${pauses.map((p) => html`<rect class="band" x="${n(x(p.from))}" y="${top - 4}" width="${n(Math.max(2, x(p.to) - x(p.from)))}" height="${bottom - top + 4}" fill="url(#p-pause)"/>`)}
${drawn.map((row, i) => {
  if (row === undefined) {
    return html`<text class="group-name" x="0" y="${rowTop(i) + 14}">${BACKTEST_HEADING}</text>\n`;
  }
  const { bug, segments } = row;
  const id = bug.id.length > 20 ? `${bug.id.slice(0, 19)}…` : bug.id;
  return html`<g><title>${bug.id}: ${oneLine(bug.title)}</title><text class="row" x="0" y="${rowTop(i) + 12}">${id}</text></g>${segments.map((s) => bar(s, x, rowTop(i)))}\n`;
})}
${span.kills.map((k) => line(k.after, "kill"))}${resumes.map((at) => line(at, "resume"))}${span.stops.map((s) => line(s.at, "stop"))}
${drawn.map((row, i) => {
  const last = row?.segments.at(-1);
  const [at, words] = last === undefined ? [LEFT + 4, row?.none] : [Math.max(x(last.from) + 2, x(last.to)) + 3, row?.mark];
  return words === undefined ? undefined : html`<text class="row halo" x="${n(at)}" y="${rowTop(i) + 12}">${words}</text>`;
})}
${labels.map((l) => html`<text class="${l.css}" x="${n(l.x)}" y="${l.lane * LANE + 13}">${l.text}</text>`)}
</svg>`;
  return html`<div class="scroll">${svg}</div>${legend}
${caption(span, past, lane.couldNotRun)}
${table(rows, past, lane.couldNotRun)}`;
}
