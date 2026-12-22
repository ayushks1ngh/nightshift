import type { BugState } from "../bug/states.js";
import { listQuotaPauses, type Bug, type Ledger } from "../ledger/index.js";
import { duration, nightSpan, oneLine, startedMs, type Facts } from "./facts.js";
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

interface Row {
  bug: Bug;
  segments: Segment[];
}

/** A bug's steps, each from one ledger record to the next, so any wait inside a step is part of it. */
function rowOf(ledger: Ledger, facts: Facts, bug: Bug, end: number): Row {
  const started = startedMs(ledger, facts, bug.id);
  const segments: Segment[] = [];
  if (started === undefined) {
    return { bug, segments };
  }
  let from = started;
  const add = (state: BugState, to: number, next?: BugState) => {
    const [kind, what] = state === "verified" && next === "located" ? (["locate", "locate"] as const) : (STEP_OF[state] ?? []);
    // A later night may still move an old PR; the picture is of this night only.
    if (kind !== undefined && what !== undefined && from <= end) {
      segments.push({ kind, what, from, to: Math.min(to, end) });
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
  return { bug, segments };
}

/** `23:05`, in UTC like every time in the ledger. */
export const clockTime = (ms: number) => new Date(ms).toISOString().slice(11, 16);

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

const END_WORDS: Readonly<Partial<Record<BugState, string>>> = { ready_for_review: "✓", stopped: "×" };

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

function table(rows: readonly Row[]): Html {
  const cells = rows.map(
    ({ bug, segments }) =>
      html`<tr><th scope="row">${bug.id}</th><td>${segments.length === 0 ? "not reached" : segments.map((s) => `${s.what} ${clockTime(s.from)}–${clockTime(s.to)}`).join(", ")}</td><td>${bug.state}</td></tr>`,
  );
  return html`<details><summary>The same picture as a table</summary><table><thead><tr><th>Bug</th><th>Steps (UTC)</th><th>State now</th></tr></thead><tbody>${cells}</tbody></table></details>`;
}

/** The night as an inline SVG: one row per bug, quota pauses as bands, kills and resumes as lines. */
export function timeline(ledger: Ledger, facts: Facts): Html {
  const span = nightSpan(ledger, facts);
  const pauses = listQuotaPauses(ledger, facts.night.id)
    .filter((pause) => !pause.endsNight)
    .map((pause) => ({ from: Date.parse(pause.at), to: Date.parse(pause.endedAt ?? pause.resumeAt), open: pause.endedAt === undefined }));
  const rows = facts.bugs.map((bug) => rowOf(ledger, facts, bug, span.end));
  const { start } = span;
  // An open pause may outlast the last record; an instant night still needs a width.
  const end = Math.max(span.end, start + MIN, ...pauses.map((pause) => pause.to));
  if (rows.length === 0 && pauses.length + span.kills.length + span.restarts.length === 0) {
    return html`<p>No bug was worked on, so there is nothing to draw.</p>`;
  }
  const x = (at: number) => LEFT + ((at - start) / (end - start)) * (WIDTH - LEFT - RIGHT);

  const labels = placeLabels([
    ...pauses.map((p) => ({ x: x(p.from), css: "l-pause", text: `▨ quota pause ${clockTime(p.from)}–${clockTime(p.to)}${p.open ? " (planned)" : ""}` })),
    ...span.kills.flatMap((k) => [
      { x: x(k.after), css: "l-kill", text: `✕ killed after ${clockTime(k.after)}` },
      { x: x(k.resumedAt), css: "l-resume", text: `▶ resumed ${clockTime(k.resumedAt)}` },
    ]),
    ...span.restarts.map((at) => ({ x: x(at), css: "l-resume", text: `▶ resumed ${clockTime(at)}` })),
  ]);
  const top = Math.max(0, ...labels.map((label) => label.lane + 1)) * LANE + 8;
  const bottom = top + rows.length * ROW + 6;
  const rowTop = (i: number) => top + i * ROW + (ROW - BAR) / 2;
  const line = (at: number, css: string) => html`<line class="${css}" x1="${n(x(at))}" x2="${n(x(at))}" y1="${top - 4}" y2="${bottom}"/>`;

  const description =
    `${clockTime(start)} to ${clockTime(end)} UTC, one row per bug (${rows.length}). Quota pauses: ${pauses.length}. ` +
    `Kills: ${span.kills.length}. Resumes: ${span.kills.length + span.restarts.length}. The table below lists each bug's steps.`;
  const svg = html`<svg class="night" viewBox="0 0 ${WIDTH} ${bottom + 22}" role="img" aria-labelledby="tl-title tl-desc">
<title id="tl-title">Timeline of the night</title><desc id="tl-desc">${description}</desc>${PATTERNS}
${ticks(start, end).map((at) => html`<line class="grid" x1="${n(x(at))}" x2="${n(x(at))}" y1="${top - 4}" y2="${bottom}"/><text class="axis" x="${n(x(at))}" y="${bottom + 15}">${clockTime(at)}</text>`)}
${pauses.map((p) => html`<rect class="band" x="${n(x(p.from))}" y="${top - 4}" width="${n(Math.max(2, x(p.to) - x(p.from)))}" height="${bottom - top + 4}" fill="url(#p-pause)"/>`)}
${rows.map(({ bug, segments }, i) => {
  const id = bug.id.length > 20 ? `${bug.id.slice(0, 19)}…` : bug.id;
  return html`<g><title>${bug.id}: ${oneLine(bug.title)}</title><text class="row" x="0" y="${rowTop(i) + 12}">${id}</text></g>${segments.map((s) => bar(s, x, rowTop(i)))}\n`;
})}
${span.kills.map((k) => html`${line(k.after, "kill")}${line(k.resumedAt, "resume")}`)}${span.restarts.map((at) => line(at, "resume"))}
${rows.map(({ bug, segments }, i) => {
  const last = segments.at(-1);
  const [at, words] = last === undefined ? [LEFT + 4, "not reached"] : [Math.max(x(last.from) + 2, x(last.to)) + 3, END_WORDS[bug.state]];
  return words === undefined ? undefined : html`<text class="row halo" x="${n(at)}" y="${rowTop(i) + 12}">${words}</text>`;
})}
${labels.map((l) => html`<text class="${l.css}" x="${n(l.x)}" y="${l.lane * LANE + 13}">${l.text}</text>`)}
</svg>`;
  return html`<div class="scroll">${svg}</div>${legend}
<p class="small">Times are UTC. A segment runs from one ledger record to the next, so waits inside a step count, and none is drawn thinner than 2 pixels. ✓ is ready for review, × is stopped. The ledger cannot see the moment of a kill: the red line is the last record before it, the dashed green line is the resume.</p>
${table(rows)}`;
}
