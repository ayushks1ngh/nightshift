import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { deadlineFrom, parseArgs, USAGE, type NightArgs } from "./args.js";
import { backtestFill, realBacktestDeps, runBacktest } from "./backtest/lane.js";
import { rerunBank } from "./bank/rerun.js";
import { mineBacktestBugs, type Mine } from "./backtest/miner.js";
import { mineOnly } from "./backtest/mine-only.js";
import { isEntryPoint } from "./entry.js";
import { lockPathFor, releaseOnExit, takeLock, type LockDeps } from "./lock.js";
import { DEMO_BASE_SHA, demoBugs, demoSteps } from "./demo.js";
import { pullState, type GitHub } from "./github/api.js";
import { gateLane } from "./lanes/gate.js";
import {
  bugCostMicros,
  closeLedger,
  countOpenedPrs,
  currentNight,
  DEFAULT_LEDGER_PATH,
  listBugs,
  openLedger,
  type Baseline,
  type BugInput,
  type Ledger,
} from "./ledger/index.js";
import { formatLine, log, type Clock, type Writer } from "./log.js";
import { DEFAULT_MEMORY_DIR, openCrewMemory } from "./memory/crew-memory.js";
import { outsideError, withRetry } from "./net/retry.js";
import { runNight } from "./night-runner.js";
import { DEFAULT_JOURNAL_PATH } from "./omega/effects.js";
import { fetchOpenBugs, takeBugs, type OpenBug } from "./roles/dispatcher.js";
import { screenBugs, type HistoryDecision } from "./roles/history.js";
import { realSteps } from "./roles/steps.js";
import { openRunLog, type RunLogOptions } from "./run-log.js";
import { ensureBaseline } from "./target/baseline.js";
import { backtestOnlyMessage, getTarget, isLive, type TargetConfig } from "./target/config.js";
import { ensureEnv } from "./target/env.js";
import { baseCommit, ensureClone } from "./target/git.js";

export { isEntryPoint };

export const EXIT_OK = 0;
export const EXIT_FAILED = 1;
export const EXIT_BAD_ARGS = 2;
/** Another night holds the lock on this ledger's directory (D53). */
export const EXIT_LOCKED = 3;

/** Runs a real night for a known target. Replaced in tests. */
export type RealNight = (args: NightArgs, config: TargetConfig, log: RunLogOptions) => Promise<void>;

/** Demo state lives apart from real nights, so a demo never resumes or blocks a real one. */
export const DEMO_DIR = ".omega/demo";
export const DEMO_STEP_MS = 2000;

export interface MainDeps {
  now?: Clock;
  out?: Writer;
  err?: Writer;
  /** Where the demo keeps its ledger, journal and run log. */
  demoDir?: string;
  /** How long each fake demo step waits. */
  demoStepMs?: number;
  realNight?: RealNight;
  /** Runs `--backtest` for a known target. Replaced in tests. */
  realBacktest?: RealNight;
  /** The default ledger, which `--fresh` must not run against once it has PRs. */
  ledgerPath?: string;
  /** How the night lock looks at other processes; replaced in tests. */
  lockDeps?: LockDeps;
}

/** How many past bugs a live night with a deadline mines to fill its spare time. */
export const FILL_BACKTEST_LIMIT = 30;

const stderr: Writer = (text) => {
  process.stderr.write(text);
};

/** Runs one night. Resolves to the process exit code instead of exiting. */
export async function main(argv: readonly string[], deps: MainDeps = {}): Promise<number> {
  const err = deps.err ?? stderr;
  const parsed = parseArgs(argv);
  if (!parsed.ok) {
    err(`${formatLine(`error: ${parsed.error}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  const { args } = parsed;
  if (args.demo !== undefined) {
    const demo = args.demo;
    const dir = args.demoDir ?? deps.demoDir ?? DEMO_DIR;
    return withNightLock(join(dir, "night.sqlite"), deps, async () => {
      await runDemo(args, demo, dir, deps);
      return EXIT_OK;
    });
  }
  let config: TargetConfig;
  try {
    config = getTarget(args.target);
  } catch (error) {
    err(`${formatLine(`error: ${(error as Error).message}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  // A live night needs the fork's CI and a SonarQube project to judge its PRs (D57).
  if (args.backtest !== true && !isLive(config)) {
    err(`${formatLine(`error: ${backtestOnlyMessage(config)}`, undefined, deps.now)}\n`);
    return EXIT_BAD_ARGS;
  }
  // Taken before anything opens the ledger, so a refused second night writes nothing.
  return withNightLock(args.ledger ?? deps.ledgerPath ?? DEFAULT_LEDGER_PATH, deps, () => runKnownTarget(args, config, deps));
}

/**
 * Runs `work` while holding the lock of the ledger's directory (D53). Returns `EXIT_LOCKED` without
 * running it when a running night holds the lock; a stale lock is taken over and logged.
 */
export async function withNightLock(ledgerPath: string, deps: MainDeps, work: () => Promise<number>): Promise<number> {
  const err = deps.err ?? stderr;
  const taken = takeLock(lockPathFor(ledgerPath), deps.lockDeps);
  if (!taken.ok) {
    const { pid, startedAt } = taken.holder;
    err(`${formatLine(`another night is already running on this ledger (pid ${pid}, since ${startedAt}); not starting a second one`, undefined, deps.now)}\n`);
    return EXIT_LOCKED;
  }
  if (taken.tookOver !== undefined) {
    const { pid, why } = taken.tookOver;
    log(`took over a stale lock${pid === 0 ? "" : ` from pid ${pid}`} (${why})`, { now: deps.now, write: deps.out });
  }
  const release = releaseOnExit(taken.lock);
  try {
    return await work();
  } finally {
    release();
  }
}

async function runKnownTarget(args: NightArgs, config: TargetConfig, deps: MainDeps): Promise<number> {
  const err = deps.err ?? stderr;
  const options = { now: deps.now, write: deps.out };
  // A backtest opens no PR, so `--fresh` cannot open a second one.
  const refusal = args.backtest === true ? undefined : whyNotFresh(args, config.key, deps.ledgerPath);
  if (refusal !== undefined) {
    err(`${formatLine(`error: ${refusal}`, undefined, deps.now)}\n${USAGE}\n`);
    return EXIT_BAD_ARGS;
  }
  const what = args.mineOnly === true ? "mine-only backtest" : args.backtest === true ? "backtest" : "night";
  const bugs = args.backtest === true ? `past bugs from ${config.upstream}, up to ${args.limit}` : `bugs from ${config.upstream}, up to ${args.limit}`;
  const window = args.until !== undefined ? `, until ${args.until}` : args.hours !== undefined ? `, for ${args.hours} h` : "";
  log(`${what} starting for ${config.key}: ${bugs}${window}`, options);
  try {
    const run = args.backtest === true ? (deps.realBacktest ?? runRealBacktest) : (deps.realNight ?? runRealNight);
    await run(args, config, options);
  } catch (error) {
    err(`${formatLine(`error: the ${what} failed: ${(error as Error).message}`, undefined, deps.now)}\n`);
    return EXIT_FAILED;
  }
  return EXIT_OK;
}

const isDefaultLedger = (path: string | undefined, defaultPath: string) => path === undefined || resolve(path) === resolve(defaultPath);

/**
 * Why `--fresh` must not run, or undefined when it may: it ignores earlier nights, so against the
 * default ledger it would open second PRs for bugs earlier nights already opened PRs for. It runs
 * only with a scratch ledger (`--ledger <path>`), or on a default ledger whose nights opened no PR (D48).
 */
export function whyNotFresh(args: NightArgs, target: string, defaultPath = DEFAULT_LEDGER_PATH): string | undefined {
  if (args.fresh !== true || !isDefaultLedger(args.ledger, defaultPath) || !existsSync(defaultPath)) {
    return undefined;
  }
  const ledger = openLedger(defaultPath);
  let prs: number;
  try {
    prs = countOpenedPrs(ledger, target);
  } finally {
    closeLedger(ledger);
  }
  if (prs === 0) {
    return undefined;
  }
  return `--fresh ignores earlier nights, and earlier nights in ${defaultPath} opened ${prs} PR(s) for ${target}; give it a scratch ledger with --ledger <path>`;
}

/** The journal that goes with a ledger: the default one, or `<name>.journal.sqlite` beside a scratch ledger. */
export function journalPathFor(ledgerPath: string | undefined, defaultPath = DEFAULT_LEDGER_PATH): string {
  if (ledgerPath === undefined || isDefaultLedger(ledgerPath, defaultPath)) {
    return DEFAULT_JOURNAL_PATH;
  }
  return join(dirname(ledgerPath), `${basename(ledgerPath, extname(ledgerPath))}.journal.sqlite`);
}

/** The lesson stores that go with a ledger: the default ones, or `<name>.memory/` beside a scratch ledger. */
export function memoryDirFor(ledgerPath: string | undefined, defaultPath = DEFAULT_LEDGER_PATH): string {
  if (ledgerPath === undefined || isDefaultLedger(ledgerPath, defaultPath)) {
    return DEFAULT_MEMORY_DIR;
  }
  return join(dirname(ledgerPath), `${basename(ledgerPath, extname(ledgerPath))}.memory`);
}

/** The tag a scratch ledger's nights carry in their ids (`scratch-<file name>`), so no branch or worktree is shared. */
export function nightTagFor(ledgerPath: string | undefined, defaultPath = DEFAULT_LEDGER_PATH): string | undefined {
  if (ledgerPath === undefined || isDefaultLedger(ledgerPath, defaultPath)) {
    return undefined;
  }
  const name = basename(ledgerPath, extname(ledgerPath))
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part !== "")
    .join("-");
  return name === "" ? "scratch" : `scratch-${name}`;
}

/** The tokens a real night needs, from the environment (or `.env`). Throws, naming what is missing, never a value. */
export function requireTokens(env: NodeJS.ProcessEnv = process.env): { github: string; sonar: string } {
  const missing = ["GITHUB_TOKEN", "SONAR_TOKEN"].filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`${missing.join(" and ")} must be set, in the environment or in .env`);
  }
  return { github: (env.GITHUB_TOKEN as string).trim(), sonar: (env.SONAR_TOKEN as string).trim() };
}

/**
 * A real night: clone and fetch the fork, take the night's base (kept from the ledger when the night
 * resumes), build the environment, run the baseline suite (once per base), queue upstream's open
 * bugs (new nights only), and run the work lane and the gate lane. A setup that fails on an outside
 * error after its calls' own retries is tried again `SETUP_TRIES` times in all, `SETUP_WAIT_MS` apart
 * (D43); only then does the night give up, since it has nothing to work on.
 */
export async function runRealNight(args: NightArgs, config: TargetConfig, logOptions: RunLogOptions): Promise<void> {
  const say = (message: string) => log(message, logOptions);
  const tokens = requireTokens();
  const ledgerPath = args.ledger ?? DEFAULT_LEDGER_PATH;
  const now = logOptions.now ?? (() => new Date());
  const setUp = () => setUpNight(args, config, { token: tokens.github, ledgerPath, now, say });
  const { clone, base, env, baseline, bugs, history } = await withRetry("setting up the night", setUp, {
    tries: SETUP_TRIES,
    waitMs: () => SETUP_WAIT_MS,
    transient: (error) => outsideError(error)?.transient === true,
  });
  const github = { repo: config.fork, token: tokens.github };
  const mine: Mine = (limit, leftOut) => mineBacktestBugs(config, { limit, leftOut, token: tokens.github, log: say });
  const memory = openCrewMemory(config.key, memoryDirFor(args.ledger));
  const summary = await runNight({
    target: config.key,
    baseSha: base,
    bugs,
    history,
    ledgerPath,
    journalPath: journalPathFor(args.ledger),
    nightTag: nightTagFor(args.ledger),
    steps: realSteps({ config, clone, env, baseline, github, bank: true, skeptic: args.noSkeptic !== true, memory }),
    purgeLessons: memory.purge,
    bank: ({ ledger, nightId, log: say }) => rerunBank({ ledger, nightId, config, clone, python: env.python, log: say }),
    gate: gateLane({ github, sonar: { projectKey: config.sonarProjectKey, token: tokens.sonar }, memory }),
    log: logOptions,
    deadline: deadlineFrom(args, now()),
    // Used only when the night has a deadline, from the flags or kept in the ledger.
    fill: backtestFill(realBacktestDeps({ config, clone, mine }), FILL_BACKTEST_LIMIT),
  });
  logOutcomes(summary.nightId, logOptions, ledgerPath);
}

/** How many times a real night tries its setup when an outside error stops it, and the wait between. */
export const SETUP_TRIES = 4;
export const SETUP_WAIT_MS = 5 * 60_000;

interface SetUpDeps {
  token: string;
  ledgerPath: string;
  now: Clock;
  say: (message: string) => void;
}

/** Clone and fetch, the base, the environment, the baseline, and (new nights only) upstream's open bugs. */
async function setUpNight(args: NightArgs, config: TargetConfig, deps: SetUpDeps) {
  const { token, ledgerPath, say } = deps;
  const clone = await ensureClone(config, undefined, { log: say });
  const existing = withLedger(ledgerPath, (ledger) => currentNight(ledger, config.key));
  const base = existing?.baseSha ?? (await baseCommit(clone));
  say(`${existing === undefined ? "new night at" : "resuming the night at"} base ${base}`);
  const env = await ensureEnv(config, clone, base, { log: say });
  let baseline: Baseline;
  try {
    baseline = await withLedgerAsync(ledgerPath, (ledger) => ensureBaseline(ledger, config, clone, env, base, { log: say }));
  } catch (error) {
    throw new Error(`baseline: ${(error as Error).message}`, { cause: error });
  }
  // A resumed night keeps its queue: bugs reported during the night wait for the next one (D11).
  const github = { repo: config.fork, token };
  const picked = existing === undefined ? await pickBugs(args, config, { ...deps, github }) : { bugs: [], history: [] };
  return { clone, base, env, baseline, ...picked };
}

export interface PickDeps {
  ledgerPath: string;
  /** The fork, to read the state of earlier nights' PRs (read-only). */
  github: GitHub;
  token: string;
  now: Clock;
  say: (message: string) => void;
  /** Reads upstream's open bugs; replaced in tests. */
  fetchBugs?: () => Promise<OpenBug[]>;
}

/**
 * A new night's queue: upstream's open bugs, less those earlier nights already settled (D48), up to
 * `--limit`. With `--fresh`, earlier nights are ignored.
 */
export async function pickBugs(args: NightArgs, config: TargetConfig, deps: PickDeps): Promise<{ bugs: BugInput[]; history: HistoryDecision[] }> {
  const open = await (deps.fetchBugs ?? (() => fetchOpenBugs(config, { token: deps.token })))();
  deps.say(`read ${open.length} open bug(s) from ${config.upstream}`);
  if (args.fresh === true) {
    deps.say("--fresh: ignoring earlier nights; any open bug may be queued");
    return { bugs: takeBugs(open, args.limit), history: [] };
  }
  const screened = await withLedgerAsync(deps.ledgerPath, (ledger) =>
    screenBugs(open, { ledger, target: config.key, now: deps.now(), prState: (n) => pullState(deps.github, n) }),
  );
  const left = screened.decisions.filter((decision) => !decision.queue).length;
  if (left > 0) {
    deps.say(`left out ${left} bug(s) that earlier nights already worked on`);
  }
  const bugs = takeBugs(screened.queue, args.limit);
  const taken = new Set(bugs.map((bug) => bug.id));
  return { bugs, history: screened.decisions.filter((decision) => !decision.queue || taken.has(decision.bugId)) };
}

/**
 * `--backtest`: past bugs of the target, each worked in a workspace with no history and graded by the
 * hidden scorer. Reads upstream only; opens no PR and touches no gate. The GitHub token, when set, is
 * used only for a higher rate limit.
 */
export async function runRealBacktest(args: NightArgs, config: TargetConfig, logOptions: RunLogOptions): Promise<void> {
  const say = (message: string) => log(message, logOptions);
  const token = process.env.GITHUB_TOKEN?.trim() || undefined;
  const mine: Mine = (limit, leftOut) => mineBacktestBugs(config, { limit, leftOut, token, log: say });
  const ledgerPath = args.ledger ?? DEFAULT_LEDGER_PATH;
  if (args.mineOnly === true) {
    await mineOnly({ config, mine, limit: args.limit, fresh: args.fresh, ledgerPath, log: logOptions });
    return;
  }
  const clone = await ensureClone(config, undefined, { log: say });
  const result = await runBacktest({
    deps: realBacktestDeps({ config, clone, mine }),
    limit: args.limit,
    ledgerPath,
    journalPath: journalPathFor(args.ledger),
    nightTag: nightTagFor(args.ledger),
    fresh: args.fresh,
    deadline: deadlineFrom(args, (logOptions.now ?? (() => new Date()))()),
    log: logOptions,
  });
  say(`scorecard: ${result.scorecard}${result.finished ? "" : " (some bugs are not scored yet; run again to go on)"}`);
}

function withLedger<T>(path: string, work: (ledger: Ledger) => T): T {
  const ledger = openLedger(path);
  try {
    return work(ledger);
  } finally {
    closeLedger(ledger);
  }
}

async function withLedgerAsync<T>(path: string, work: (ledger: Ledger) => Promise<T>): Promise<T> {
  const ledger = openLedger(path);
  try {
    return await work(ledger);
  } finally {
    closeLedger(ledger);
  }
}

/** One line per bug: its state, why it stopped, and what Tirion cost for it. */
export function logOutcomes(nightId: string, logOptions: RunLogOptions, ledgerPath = DEFAULT_LEDGER_PATH): void {
  const runLog = openRunLog(nightId, logOptions);
  const ledger = openLedger(ledgerPath);
  try {
    for (const bug of listBugs(ledger, nightId)) {
      const cost = (bugCostMicros(ledger, nightId, bug.id) / 1_000_000).toFixed(4);
      const why = bug.stopReason === undefined ? "" : `: ${bug.stopReason}`;
      runLog(`outcome ${bug.state}${why}; tirion cost est. $${cost}`, bug.id);
    }
  } finally {
    closeLedger(ledger);
  }
}

async function runDemo(args: NightArgs, n: number, dir: string, deps: MainDeps): Promise<void> {
  await runNight({
    target: args.target,
    baseSha: DEMO_BASE_SHA,
    bugs: demoBugs(n),
    steps: demoSteps(args.demoStepMs ?? deps.demoStepMs ?? DEMO_STEP_MS),
    ledgerPath: join(dir, "night.sqlite"),
    journalPath: join(dir, "journal.sqlite"),
    log: { runsDir: join(dir, "runs"), now: deps.now, write: deps.out },
  });
}

/** Loads `.env` into the environment when the file exists, with Node's own parser. Never logs a value. */
export function loadDotEnv(path = ".env"): boolean {
  if (!existsSync(path)) {
    return false;
  }
  process.loadEnvFile(path);
  return true;
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  loadDotEnv();
  process.exitCode = await main(process.argv.slice(2));
}
