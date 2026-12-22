export interface NightArgs {
  target: string;
  owner: string;
  repo: string;
  /** Run this many fake bugs instead of real ones. */
  demo?: number;
  /** How many open bugs a new night queues; with `backtest`, how many past bugs it mines. */
  limit: number;
  /** Run the backtest lane instead of a live night. */
  backtest?: boolean;
  /** With `backtest`: list the cases the miner finds and their bases, then exit; no Tirion call (D57). */
  mineOnly?: boolean;
  /** `HH:MM` local time: the night, or the backtest, ends at the next such time. */
  until?: string;
  /** The night, or the backtest, ends this many hours after it starts. */
  hours?: number;
  /**
   * Ignore earlier nights and queue every open bug; for demos with a scratch ledger (D48). With
   * `backtest`, cases earlier backtest nights settled are queued again (D57).
   */
  fresh?: boolean;
  /** Skip the Skeptic's challenge of each fix (D56). */
  noSkeptic?: boolean;
  /** The night ledger to use instead of the default; its journal sits beside it. */
  ledger?: string;
  /** With `demo`: where the demo keeps its state, instead of `.omega/demo`. */
  demoDir?: string;
  /** With `demo`: how long each fake step takes. */
  demoStepMs?: number;
}

export type ParseResult = { ok: true; args: NightArgs } | { ok: false; error: string };

export const USAGE =
  "usage: npm run night -- --target <owner>/<repo> [--limit <n>] [--until <HH:MM> | --hours <n>] [--fresh] [--no-skeptic] [--ledger <path>] [--backtest [--mine-only]] [--demo <n> [--demo-dir <path>] [--demo-step-ms <n>]]";

export const MAX_DEMO_BUGS = 100;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 100;
export const MAX_HOURS = 24;
export const MAX_DEMO_STEP_MS = 60_000;

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

// GitHub owners: letters, digits and single hyphens, up to 39 characters, no leading hyphen.
const OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

const fail = (error: string): ParseResult => ({ ok: false, error });

const FLAGS: Readonly<Record<string, string>> = {
  "--target": "a value like owner/repo",
  "--demo": "a number of bugs",
  "--limit": "a number of bugs",
  "--until": "a local time like 06:30",
  "--hours": "a number of hours",
  "--ledger": "a path to a ledger file",
  "--demo-dir": "a folder for the demo's state",
  "--demo-step-ms": "a number of milliseconds",
};

/** Flags without a value. */
const SWITCHES = new Set(["--backtest", "--fresh", "--mine-only", "--no-skeptic"]);

function wholeNumber(flag: string, value: string | undefined, max: number, fallback?: number): number | string {
  if (value === undefined) {
    return fallback ?? 0;
  }
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    return `${flag} "${value}" must be a whole number from 1 to ${max}`;
  }
  return Number(value);
}

/** Parses the night's flags (see `USAGE`) from argv, without the node and script entries. */
export function parseArgs(argv: readonly string[]): ParseResult {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (SWITCHES.has(arg)) {
      if (values.has(arg)) {
        return fail(`${arg} was given more than once`);
      }
      values.set(arg, "");
      continue;
    }
    const needs = FLAGS[arg];
    if (needs === undefined) {
      return fail(`unknown argument "${arg}"`);
    }
    if (values.has(arg)) {
      return fail(`${arg} was given more than once`);
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) {
      return fail(`${arg} needs ${needs}`);
    }
    values.set(arg, value);
  }
  const target = values.get("--target");
  if (target === undefined) {
    return fail("missing --target owner/repo");
  }
  const parsed = parseTarget(target);
  if (!parsed.ok) {
    return parsed;
  }
  const limit = wholeNumber("--limit", values.get("--limit"), MAX_LIMIT, DEFAULT_LIMIT);
  if (typeof limit === "string") {
    return fail(limit);
  }
  const window = parseWindow(values);
  if (typeof window === "string") {
    return fail(window);
  }
  const backtest = values.has("--backtest");
  const noSkeptic = values.has("--no-skeptic");
  if (noSkeptic && (backtest || values.has("--demo"))) {
    return fail("--no-skeptic is for a live night, not --backtest or --demo");
  }
  const mineOnly = values.has("--mine-only");
  if (mineOnly && !backtest) {
    return fail("--mine-only is for --backtest");
  }
  if (mineOnly && Object.keys(window).length > 0) {
    return fail("--mine-only runs no bug; --until and --hours are for a night or a backtest that does");
  }
  const history = historyFlags(values);
  const modes = { ...(backtest ? { backtest } : {}), ...(mineOnly ? { mineOnly } : {}), ...(noSkeptic ? { noSkeptic } : {}) };
  const args: NightArgs = { ...parsed.args, limit, ...window, ...modes, ...history };
  const demo = values.get("--demo");
  const demoDir = values.get("--demo-dir");
  const stepMs = values.get("--demo-step-ms");
  if (demo === undefined) {
    return demoDir === undefined && stepMs === undefined ? { ok: true, args } : fail("--demo-dir and --demo-step-ms are for --demo");
  }
  if (backtest) {
    return fail("--demo and --backtest cannot be used together");
  }
  if (Object.keys(history).length > 0) {
    return fail("--fresh and --ledger are for a live night; --demo keeps its own ledger");
  }
  const demoCount = wholeNumber("--demo", demo, MAX_DEMO_BUGS);
  if (typeof demoCount === "string") {
    return fail(demoCount);
  }
  const demoStepMs = stepMs === undefined ? undefined : wholeNumber("--demo-step-ms", stepMs, MAX_DEMO_STEP_MS);
  if (typeof demoStepMs === "string") {
    return fail(demoStepMs);
  }
  const extra = { ...(demoDir === undefined ? {} : { demoDir }), ...(demoStepMs === undefined ? {} : { demoStepMs }) };
  return { ok: true, args: { ...args, demo: demoCount, ...extra } };
}

function historyFlags(values: ReadonlyMap<string, string>): { fresh?: boolean; ledger?: string } {
  const ledger = values.get("--ledger");
  return { ...(values.has("--fresh") ? { fresh: true } : {}), ...(ledger === undefined ? {} : { ledger }) };
}

/** `--until HH:MM` or `--hours <n>` (0 < n <= 24, decimals allowed), never both. */
function parseWindow(values: ReadonlyMap<string, string>): { until?: string; hours?: number } | string {
  const until = values.get("--until");
  const hours = values.get("--hours");
  if (until !== undefined && hours !== undefined) {
    return "give --until or --hours, not both";
  }
  if (until !== undefined) {
    return HH_MM.test(until) ? { until } : `--until "${until}" must be a 24-hour local time like 06:30`;
  }
  if (hours !== undefined) {
    const n = Number(hours);
    if (!/^\d+(\.\d+)?$/.test(hours) || n <= 0 || n > MAX_HOURS) {
      return `--hours "${hours}" must be a number of hours above 0 and at most ${MAX_HOURS}`;
    }
    return { hours: n };
  }
  return {};
}

/**
 * When a night started at `now` must end: the next local `HH:MM` after `now` (tomorrow when it has
 * passed today), or `hours` from `now`. Undefined without either.
 */
export function deadlineFrom(window: { until?: string; hours?: number }, now: Date): Date | undefined {
  if (window.hours !== undefined) {
    return new Date(now.getTime() + window.hours * 3_600_000);
  }
  const match = window.until === undefined ? null : HH_MM.exec(window.until);
  if (match === null) {
    return undefined;
  }
  const at = new Date(now.getTime());
  at.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1);
  }
  return at;
}

function parseTarget(target: string): ParseResult {
  const parts = target.split("/");
  if (parts.length !== 2) {
    return fail(`target "${target}" must look like owner/repo`);
  }
  const [owner, repo] = parts as [string, string];
  if (!OWNER.test(owner)) {
    return fail(`target "${target}" has an invalid owner "${owner}"`);
  }
  if (!REPO.test(repo) || repo === "." || repo === "..") {
    return fail(`target "${target}" has an invalid repository name "${repo}"`);
  }
  return { ok: true, args: { target, owner, repo, limit: DEFAULT_LIMIT } };
}
