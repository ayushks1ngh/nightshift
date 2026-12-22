// A backtest run on its own waits out the model quota, with an injected clock and no real waiting (D62).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runBacktest, type BacktestDeps, type BacktestOptions } from "../src/backtest/lane.js";
import type { BacktestCase } from "../src/backtest/miner.js";
import type { Score } from "../src/backtest/scorer.js";
import {
  closeLedger,
  getBug,
  getNight,
  getNote,
  listNightEvents,
  listQuotaPauses,
  openLedger,
  openQuotaPause,
  recordNightEvent,
  replaceDeadline,
  type Ledger,
} from "../src/ledger/index.js";
import { LOCK_FILE, type LockDeps } from "../src/lock.js";
import { localTime } from "../src/log.js";
import { withRetry } from "../src/net/retry.js";
import { EXIT_LOCKED, EXIT_OK, main } from "../src/night.js";
import { getTarget } from "../src/target/config.js";
import { QuotaExhaustedError } from "../src/tirion/quota.js";
import { recordingSteps, tempDir } from "./helpers.js";

const START = Date.parse("2026-12-22T06:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const TAG = "scratch-night";
const NIGHT = "2026-12-22-scratch-night-backtest-ayushks1ngh-packaging";
const config = getTarget("ayushks1ngh/packaging");
const id = (n: number) => `bt-packaging-${n}`;
const iso = (ms: number) => new Date(ms).toISOString();

let temp: ReturnType<typeof tempDir>;
let clock: number;
let out: string[];
/** Steps, scores and sleeps, in the order they happened. */
let order: string[];

beforeEach(() => {
  temp = tempDir("backtest-quota-");
  clock = START;
  out = [];
  order = [];
});

afterEach(() => temp.remove());

const kase = (n: number): BacktestCase => ({
  issue: { number: n, title: `Past bug ${n}`, body: "body", url: `https://github.com/pypa/packaging/issues/${n}`, closedAt: "2026-06-01T00:00:00Z" },
  pr: 1000 + n,
  mergeSha: "m".repeat(40),
  baseSha: `${n}`.padEnd(40, "0"),
  testFiles: ["tests/test_x.py"],
});
const MATCH: Score = { verdict: "matches maintainers", detail: "pass", oracle: ["t"], ourTestAgrees: "yes", agreeDetail: "" };

/** Past bugs 1 to `count`; `onStep` can fail a step. */
function deps(count: number, onStep: (step: string) => void | Promise<void> = () => undefined): BacktestDeps {
  return {
    config,
    runsDir: join(temp.dir, "runs"),
    mine: async (limit) => Array.from({ length: count }, (_, i) => kase(i + 1)).slice(0, limit),
    stepsFor: async () =>
      recordingSteps(async (name, bugId) => {
        order.push(`${bugId}:${name}`);
        await onStep(`${bugId}:${name}`);
        return undefined;
      }).steps,
    score: async (_context, _night, bug) => {
      order.push(`${bug.id}:score`);
      return MATCH;
    },
  };
}

/** Fails `step` once with a quota that resets at `resetsAt`. */
function quotaOnce(step: string, resetsAt: number) {
  let left = 1;
  return (name: string) => {
    if (name === step && left-- > 0) {
      throw new QuotaExhaustedError(`tirion session s hit the model quota; resets at ${iso(resetsAt)}`, new Date(resetsAt));
    }
  };
}

const options = (d: BacktestDeps, extra: Partial<BacktestOptions> = {}): BacktestOptions => ({
  deps: d,
  limit: 10,
  ledgerPath: join(temp.dir, "night.sqlite"),
  journalPath: join(temp.dir, "journal.sqlite"),
  nightTag: TAG,
  log: { runsDir: join(temp.dir, "runs"), now: () => new Date(clock), write: (text) => out.push(text) },
  pollMs: 30 * MIN,
  sleep: async (ms) => {
    order.push(`sleep ${ms / MIN}`);
    clock += ms;
  },
  every: () => () => undefined,
  ...extra,
});

const killedSleep = async () => {
  throw new Error("killed");
};

function withLedger<T>(work: (ledger: Ledger) => T): T {
  const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(clock) });
  try {
    return work(ledger);
  } finally {
    closeLedger(ledger);
  }
}

const attempted = (path: string) => JSON.parse(readFileSync(path.replace(/md$/, "json"), "utf8")).totals.attempted as number;

describe("a backtest run on its own, out of model quota", () => {
  it("records the pause, waits for the reset plus 2 minutes, and resumes the same step", async () => {
    const reset = START + 60 * MIN;
    const resumeAt = reset + 2 * MIN;
    let tick: () => void = () => undefined;
    const result = await runBacktest(
      options(deps(2, quotaOnce(`${id(1)}:reproduce`, reset)), {
        every: (_ms, fn) => {
          tick = fn;
          return () => undefined;
        },
        sleep: async (ms) => {
          tick();
          order.push(`sleep ${ms / MIN}`);
          clock += ms;
        },
      }),
    );
    expect(result).toEqual({ nightId: NIGHT, scorecard: join(temp.dir, "runs", "backtest-2026-12-22-scratch-night", "scorecard.md"), finished: true });
    // Triage is not repeated: the step that hit the quota runs again, then the bug goes on.
    expect(order).toEqual([
      ...["triage", "reproduce"].map((s) => `${id(1)}:${s}`),
      ...["sleep 30", "sleep 30", "sleep 2"],
      ...["reproduce", "verify", "fix", "score"].map((s) => `${id(1)}:${s}`),
      ...["triage", "reproduce", "verify", "fix", "score"].map((s) => `${id(2)}:${s}`),
    ]);
    const text = out.join("");
    expect(text).toContain(`[${id(1)}] model quota exhausted; pausing until ${localTime(new Date(resumeAt))}\n`);
    expect(text).toContain(`heartbeat: 0 of 2 past bug(s) scored; paused for the model quota until ${localTime(new Date(resumeAt))}\n`);
    expect(text).toContain(`[night] model quota pause over; resuming bug ${id(1)}\n`);
    withLedger((ledger) => {
      expect(listQuotaPauses(ledger, NIGHT)).toEqual([
        expect.objectContaining({ bugId: id(1), resetsAt: iso(reset), resumeAt: iso(resumeAt), at: iso(START), endedAt: iso(resumeAt), endsNight: false }),
      ]);
      expect(getBug(ledger, NIGHT, id(1))?.state).toBe("fixed");
    });
  });

  it("resumes the paused bug before one that an outside error left earlier in the queue", async () => {
    const quota = quotaOnce(`${id(2)}:reproduce`, START + 10 * MIN);
    let blips = 1;
    const d = deps(2, async (step) => {
      if (step === `${id(1)}:triage` && blips-- > 0) {
        await withRetry("GitHub: reading", () => Promise.reject(new TypeError("fetch failed")), { tries: 1 });
      }
      quota(step);
    });
    expect((await runBacktest(options(d))).finished).toBe(true);
    expect(order.slice(0, 5)).toEqual([`${id(1)}:triage`, `${id(2)}:triage`, `${id(2)}:reproduce`, "sleep 12", `${id(2)}:reproduce`]);
    expect(order.at(-1)).toBe(`${id(1)}:score`);
  });

  it("without a deadline, waits however long the reset is", async () => {
    const reset = START + 5 * 24 * HOUR;
    expect((await runBacktest(options(deps(1, quotaOnce(`${id(1)}:fix`, reset)), { pollMs: HOUR }))).finished).toBe(true);
    expect(clock).toBe(reset + 2 * MIN);
  });

  it("stops cleanly when the quota comes back after the stop time, scores what is done, and a rerun finishes the rest", async () => {
    const reset = START + 3 * HOUR;
    const d = deps(2, quotaOnce(`${id(2)}:reproduce`, reset));
    const deadline = new Date(START + 2 * HOUR);
    const first = await runBacktest(options(d, { deadline }));
    expect(first.finished).toBe(false);
    expect(order.some((step) => step.startsWith("sleep"))).toBe(false);
    expect(out.join("")).toContain(
      `[${id(2)}] model quota exhausted; it resets at ${localTime(new Date(reset))}, after the backtest's stop time ${localTime(new Date(START + 100 * MIN))}: ending the backtest\n`,
    );
    expect(out.join("")).toContain("backtest stopped with 1 bug(s) not scored yet; scorecard: ");
    expect(attempted(first.scorecard)).toBe(1);
    withLedger((ledger) => {
      expect(listQuotaPauses(ledger, NIGHT)).toEqual([expect.objectContaining({ bugId: id(2), endsNight: true })]);
      expect(getBug(ledger, NIGHT, id(2))?.state).toBe("triaged");
      expect(getNote(ledger, NIGHT, id(2), "score")).toBeUndefined();
      expect(listNightEvents(ledger, NIGHT).map((e) => e.kind)).toEqual(["start", "end"]);
      expect(getNight(ledger, NIGHT)?.deadline).toBe(deadline.toISOString());
    });

    // The last run ended by itself, so its deadline does not bind this one.
    order.length = 0;
    const second = await runBacktest(options(d));
    expect(second).toEqual({ nightId: NIGHT, scorecard: first.scorecard, finished: true });
    expect(order).toEqual(["reproduce", "verify", "fix", "score"].map((s) => `${id(2)}:${s}`));
    withLedger((ledger) => expect(getNight(ledger, NIGHT)?.deadline).toBeUndefined());
  });

  it("starts no bug in the last 20 minutes before the deadline", async () => {
    const d = deps(3, (step) => {
      clock += step.endsWith(":fix") ? 50 * MIN : 0;
    });
    const result = await runBacktest(options(d, { deadline: new Date(START + 2 * HOUR) }));
    expect(result.finished).toBe(false);
    expect(attempted(result.scorecard)).toBe(2);
    expect(out.join("")).toContain(`deadline ${iso(START + 2 * HOUR)}; no new work after ${iso(START + 100 * MIN)}\n`);
    expect(out.join("")).toContain("less than 20 min to the deadline: starting no new work\n");
  });

  it("killed during the pause, a rerun waits out the rest and keeps the deadline", async () => {
    const reset = START + 60 * MIN;
    const deadline = new Date(START + 4 * HOUR);
    const d = deps(2, quotaOnce(`${id(1)}:reproduce`, reset));
    await expect(runBacktest(options(d, { deadline, sleep: killedSleep }))).rejects.toThrow("killed");
    withLedger((ledger) => expect(openQuotaPause(ledger, NIGHT)?.resumeAt).toBe(iso(reset + 2 * MIN)));

    clock = START + 30 * MIN;
    order.length = 0;
    out.length = 0;
    const again = await runBacktest(options(d, { deadline: new Date(clock + 4 * HOUR) }));
    expect(again.finished).toBe(true);
    expect(order.slice(0, 3)).toEqual(["sleep 30", "sleep 2", `${id(1)}:reproduce`]);
    expect(out.join("")).toContain(`[${id(1)}] resuming a model quota pause; waiting until ${localTime(new Date(reset + 2 * MIN))}\n`);
    withLedger((ledger) => {
      expect(listQuotaPauses(ledger, NIGHT)).toEqual([expect.objectContaining({ at: iso(START), endedAt: iso(reset + 2 * MIN) })]);
      expect(getNight(ledger, NIGHT)?.deadline).toBe(deadline.toISOString());
      expect(listNightEvents(ledger, NIGHT).map((e) => e.kind)).toEqual(["start", "resume", "end"]);
    });
  });

  it("killed during the pause, a rerun with too little time for the reset ends at once", async () => {
    const d = deps(1, quotaOnce(`${id(1)}:reproduce`, START + 5 * HOUR));
    await expect(runBacktest(options(d, { sleep: killedSleep }))).rejects.toThrow("killed");
    order.length = 0;
    const again = await runBacktest(options(d, { deadline: new Date(START + HOUR) }));
    expect(again.finished).toBe(false);
    expect(order).toEqual([]);
    expect(out.join("")).toContain("ending the backtest\n");
    withLedger((ledger) => expect(openQuotaPause(ledger, NIGHT)).toBeUndefined());
  });

  it("replaces a kept deadline that has already passed", async () => {
    const d = deps(1, quotaOnce(`${id(1)}:reproduce`, START + 10 * MIN));
    await expect(runBacktest(options(d, { sleep: killedSleep }))).rejects.toThrow("killed");
    withLedger((ledger) => {
      replaceDeadline(ledger, NIGHT, new Date(START + HOUR));
      recordNightEvent(ledger, NIGHT, "resume");
    });
    clock = START + 2 * HOUR;
    expect((await runBacktest(options(d))).finished).toBe(true);
  });

  it("holds the night lock during the pause, so a second night is refused", async () => {
    const ledgerPath = join(temp.dir, "night.sqlite");
    const lockDeps: LockDeps = { pid: 4242, now: () => new Date(clock), command: "node src/night.ts", host: "h", alive: () => true, commandLine: () => ["node", "src/night.ts"] };
    const argv = ["--target", "ayushks1ngh/packaging", "--backtest", "--ledger", ledgerPath];
    const shared = { now: () => new Date(clock), out: (t: string) => out.push(t), err: (t: string) => out.push(t), lockDeps };
    const codes: number[] = [];
    const code = await main(argv, {
      ...shared,
      realBacktest: async () => {
        await runBacktest(
          options(deps(1, quotaOnce(`${id(1)}:reproduce`, START + 10 * MIN)), {
            sleep: async (ms) => {
              codes.push(await main(argv, { ...shared, realBacktest: async () => void order.push("second") }));
              clock += ms;
            },
          }),
        );
      },
    });
    expect(code).toBe(EXIT_OK);
    expect(codes).toEqual([EXIT_LOCKED]);
    expect(order).not.toContain("second");
    expect(existsSync(join(temp.dir, LOCK_FILE))).toBe(false);
  });
});
