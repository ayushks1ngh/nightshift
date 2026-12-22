import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backtestFill, BATCH_SIZE, MINE_AGAIN_MS, openBacktestNight, queueCases, runBacktest, runBatch, type BacktestDeps } from "../src/backtest/lane.js";
import { SCORECARD_USAGE, scorecardMain } from "../src/backtest/cli.js";
import type { BacktestCase } from "../src/backtest/miner.js";
import { buildScorecard, scorecardDir, scorecardMarkdown } from "../src/backtest/scorecard.js";
import { ORACLE_CANNOT_RUN, type Score } from "../src/backtest/scorer.js";
import {
  closeLedger,
  COST_NOTE,
  countOutsideErrors,
  finishNight,
  getBug,
  getNote,
  listBugs,
  listNightEvents,
  moveBug,
  openLedger,
  recordTirionRun,
  setNote,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { withRetry } from "../src/net/retry.js";
import { MAX_OUTSIDE_DEFERRALS } from "../src/night-runner.js";
import { openJournal } from "../src/omega/effects.js";
import { BaselineError } from "../src/target/baseline.js";
import { getTarget } from "../src/target/config.js";
import { recordingSteps, tempDir } from "./helpers.js";

const config = getTarget("ayushks1ngh/black");
const fixed = () => new Date("2026-12-20T21:30:00.000Z");
const NIGHT = "2026-12-20-backtest-ayushks1ngh-black";

const kase = (n: number): BacktestCase => ({
  issue: { number: n, title: `Past bug ${n}`, body: "body", url: `https://github.com/psf/black/issues/${n}`, closedAt: "2026-06-01T00:00:00Z" },
  pr: 1000 + n,
  mergeSha: "m".repeat(40),
  baseSha: `${n}`.padEnd(40, "0"),
  testFiles: ["tests/test_x.py"],
});

const VERDICT_OF: Record<number, Score> = {
  1: { verdict: "matches maintainers", detail: "pass", oracle: ["t"], ourTestAgrees: "yes", agreeDetail: "" },
  2: { verdict: "differs", detail: "1 fails", oracle: ["t"], ourTestAgrees: "no", agreeDetail: "" },
  3: { verdict: "no fix", detail: "our checks accepted no fix", oracle: ["t"], ourTestAgrees: "n/a", agreeDetail: "" },
  4: { verdict: "invalid oracle", detail: "passes at the base", oracle: [], ourTestAgrees: "yes", agreeDetail: "" },
  5: { verdict: "cannot score", detail: "cannot run", oracle: ["t"], ourTestAgrees: "n/a", agreeDetail: "" },
};

let temp: ReturnType<typeof tempDir>;
let out: string[];
let scored: string[];
let order: string[];

beforeEach(() => {
  temp = tempDir("backtest-");
  out = [];
  scored = [];
  order = [];
});

afterEach(() => {
  temp.remove();
});

/** Fake deps: bug 3 stops at triage, bug 2's steps record a Tirion cost; the scorer gives VERDICT_OF. */
function deps(cases: BacktestCase[], extra: Partial<BacktestDeps> = {}): BacktestDeps {
  return {
    config,
    runsDir: join(temp.dir, "runs"),
    mine: async (limit) => cases.slice(0, limit),
    stepsFor: async (context, night, bug) => {
      const { steps } = recordingSteps((name, bugId) => {
        order.push(`${bugId}:${name}`);
        if (bugId === "bt-black-3" && name === "triage") {
          return { stop: "triage: not_bug: a feature request" };
        }
        if (name === "triage") {
          setNote(context.ledger, night.id, bugId, "triage", { kind: "bug", reason: "r" });
        }
        if (bugId === "bt-black-2" && name === "fix") {
          recordTirionRun(context.ledger, night.id, { bugId, step: "fix-1", sessionId: "s", exitCode: 0, exitClassification: "success", costUsdMicros: 2_000_000, permissionDecisions: 0 });
        }
        return undefined;
      });
      expect(bug.id).toMatch(/^bt-black-/);
      return steps;
    },
    score: async (_context, _night, bug) => {
      // The agent is done with the bug before the scorer runs.
      expect(["fixed", "stopped"]).toContain(bug.state);
      order.push(`${bug.id}:score`);
      scored.push(bug.id);
      return VERDICT_OF[Number(bug.id.split("-").at(-1))] as Score;
    },
    ...extra,
  };
}

const options = (d: BacktestDeps, limit = 10) => ({
  deps: d,
  limit,
  ledgerPath: join(temp.dir, "night.sqlite"),
  journalPath: join(temp.dir, "journal.sqlite"),
  log: { runsDir: join(temp.dir, "runs"), now: fixed, write: (text: string) => out.push(text) },
});

/** The bug ids a night queued, in order. */
const getBugIds = (nightId: string) => withLedger((ledger) => listBugs(ledger, nightId).map((bug) => bug.id));

function withLedger<T>(fn: (ledger: Ledger) => T): T {
  const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
  try {
    return fn(ledger);
  } finally {
    closeLedger(ledger);
  }
}

describe("runBacktest", () => {
  it("works each past bug without locate or publish, scores it after, and writes the scorecard", async () => {
    const result = await runBacktest(options(deps([1, 2, 3, 4].map(kase))));
    expect(result).toEqual({ nightId: NIGHT, scorecard: join(temp.dir, "runs", "backtest-2026-12-20", "scorecard.md"), finished: true });
    expect(order.filter((c) => c.startsWith("bt-black-1:"))).toEqual(["bt-black-1:triage", "bt-black-1:reproduce", "bt-black-1:verify", "bt-black-1:fix", "bt-black-1:score"]);
    expect(order.filter((c) => c.startsWith("bt-black-3:"))).toEqual(["bt-black-3:triage", "bt-black-3:score"]);
    expect(order.some((c) => c.endsWith(":locate") || c.endsWith(":publish"))).toBe(false);
    withLedger((ledger) => {
      expect(getBug(ledger, NIGHT, "bt-black-1")?.state).toBe("fixed");
      expect(getNote(ledger, NIGHT, "bt-black-1", "locate")).toEqual({ located: false, reason: "backtest: the workspace has no history to bisect" });
      expect(getNote<Score>(ledger, NIGHT, "bt-black-2", "score")?.verdict).toBe("differs");
      expect(listNightEvents(ledger, NIGHT).map((e) => e.kind)).toEqual(["start", "end"]);
    });
    const json = JSON.parse(readFileSync(join(temp.dir, "runs", "backtest-2026-12-20", "scorecard.json"), "utf8"));
    expect(json.totals).toEqual({
      attempted: 4,
      triagedAsBug: { count: 3, of: 4, percent: 75 },
      reproduced: { count: 3, of: 4, percent: 75 },
      fixed: { count: 3, of: 4, percent: 75 },
      matches: { count: 1, of: 2, percent: 50 },
      verdicts: { "matches maintainers": 1, differs: 1, "cannot score": 0, "invalid oracle": 1, "no fix": 1 },
      ourTestAgrees: { count: 2, of: 3, percent: 67 },
      costUsd: 2,
    });
    const md = readFileSync(result.scorecard, "utf8");
    expect(md).toContain("- Our fix passes the maintainers' own tests: 1 of 2 (50%) of the fixes the scorer could grade");
    expect(md).toContain("| bt-black-3 | [3](https://github.com/psf/black/issues/3) Past bug 3 | not_bug | no | no | no fix: our checks accepted no fix | n/a | $0.0000 |");
    expect(md).toContain("| bt-black-2 | [2](https://github.com/psf/black/issues/2) Past bug 2 | bug | yes | yes | differs: 1 fails | no | $2.0000 |");
    expect(md).toContain("The model may have seen some of these upstream fixes in training.");
  });

  it("goes on after a kill without running a scored bug again, and a new backtest skips bugs already scored", async () => {
    // The first process scored bug 1, got bug 2 to `fixed`, and was killed before scoring it.
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const context = { ledger, journal, log: () => undefined };
      const { night } = openBacktestNight(ledger, config.key);
      queueCases(ledger, config, night.id, [1, 2, 3, 4].map(kase));
      expect(await runBatch(context, deps([]), night.id, () => true, 1)).toBe(1);
      for (const state of ["triaged", "reproduced", "verified", "fixed"] as const) {
        moveBug(ledger, night.id, "bt-black-2", state);
      }
    } finally {
      journal.close();
      closeLedger(ledger);
    }
    expect(scored).toEqual(["bt-black-1"]);
    order.length = 0;
    const again = await runBacktest(options(deps([1, 2, 3, 4].map(kase))));
    expect(again.finished).toBe(true);
    // Bug 2 was done before the kill, so only its scorer ran again; bug 1 was not touched.
    expect(order.filter((c) => c.startsWith("bt-black-2:"))).toEqual(["bt-black-2:score"]);
    expect(order.some((c) => c.startsWith("bt-black-1:"))).toBe(false);
    withLedger((ledger) => expect(listNightEvents(ledger, NIGHT).map((e) => e.kind)).toEqual(["start", "resume", "end"]));

    order.length = 0;
    const third = await runBacktest(options(deps([1, 2, 3, 4, 5].map(kase)), 2));
    expect(third.nightId).toBe(`${NIGHT}-2`);
    expect(new Set(order.map((c) => c.split(":")[0]))).toEqual(new Set(["bt-black-5"]));
    expect(third.scorecard).toBe(join(temp.dir, "runs", "backtest-2026-12-20-2", "scorecard.md"));
  });

  it("stops a bug whose steps fail and still scores it; a failing scorer is cannot score", async () => {
    const d = deps([1, 2].map(kase), {
      stepsFor: async () => {
        throw new Error("no venv");
      },
      score: async (_c, _n, bug) => {
        if (bug.id === "bt-black-2") {
          throw new Error("disk full");
        }
        return VERDICT_OF[3] as Score;
      },
    });
    await runBacktest(options(d));
    withLedger((ledger) => {
      expect(getBug(ledger, NIGHT, "bt-black-1")?.stopReason).toBe("error: no venv");
      expect(getNote<Score>(ledger, NIGHT, "bt-black-2", "score")).toMatchObject({ verdict: "cannot score", detail: "the scorer failed: disk full" });
    });
    expect(out.join("")).toContain("[bt-black-2] backtest: stopped; hidden scorer: cannot score (the scorer failed: disk full)");
  });

  it("leaves a bug for a later batch after a transient outside error, and stops it after too many", async () => {
    let blips = 2;
    const outside = () => withRetry("GitHub: reading", () => Promise.reject(new TypeError("fetch failed")), { tries: 1 });
    const d = deps([1, 2].map(kase), {
      stepsFor: async (_context, _night, bug) =>
        recordingSteps(async (name) => {
          if (name === "triage" && (bug.id === "bt-black-2" || blips-- > 0)) {
            await outside();
          }
          return undefined;
        }).steps,
    });
    await runBacktest(options(d));
    withLedger((ledger) => {
      expect(getBug(ledger, NIGHT, "bt-black-1")?.state).toBe("fixed");
      expect(getBug(ledger, NIGHT, "bt-black-2")?.stopReason).toBe("error: fetch failed");
      expect(countOutsideErrors(ledger, NIGHT, "deferred", "bt-black-1")).toBe(2);
      expect(countOutsideErrors(ledger, NIGHT, "deferred", "bt-black-2")).toBe(MAX_OUTSIDE_DEFERRALS);
      expect(countOutsideErrors(ledger, NIGHT, "stopped")).toBe(1);
    });
    expect(out.join("")).toContain("[bt-black-1] outside error; leaving the bug for a later batch: fetch failed");
  });

  it("ends a backtest alone with a clear error when mining fails", async () => {
    const d = deps([], {
      mine: async () => {
        throw new Error("GitHub: reading closed issues of psf/black (page 1) failed: fetch failed");
      },
    });
    await expect(runBacktest(options(d))).rejects.toThrow("backtest: mining past bugs failed: GitHub: reading closed issues");
  });

  it("stops a case on a baseline error as an outside error, queues it again next night, and leaves it out after the same error on 2 nights", async () => {
    let run = 0;
    const d = deps([1, 2].map(kase), {
      stepsFor: async (context, night, bug, k) => {
        if (bug.id === "bt-black-1") {
          // The temp dir differs on every run; the error is the same.
          throw new BaselineError(`the full suite could not run at the base 100000000000: no test report (exit 3): ENOENT: no such file or directory, open '/tmp/hs-junit-${run++}/junit.xml'`);
        }
        return deps([]).stepsFor(context, night, bug, k);
      },
    });
    const first = await runBacktest(options(d));
    expect(first.finished).toBe(true);
    // The scorer needs the same baseline, so it is not run for the case.
    expect(scored).toEqual(["bt-black-2"]);
    withLedger((ledger) => {
      expect(getBug(ledger, NIGHT, "bt-black-1")?.stopReason).toMatch(/^error: the full suite could not run at the base 100000000000: /);
      expect(getNote<Score>(ledger, NIGHT, "bt-black-1", "score")).toMatchObject({ verdict: "cannot score", detail: expect.stringMatching(/^the full suite could not run/) });
      expect(countOutsideErrors(ledger, NIGHT, "baseline", "bt-black-1")).toBe(1);
      expect(countOutsideErrors(ledger, NIGHT, "stopped")).toBe(0);
    });
    expect(out.join("")).toContain("[bt-black-1] outside error (baseline): the suite could not run at this base; a later backtest night tries the case again");

    // The next backtest night queues the case again, and only it: case 2 has a verdict.
    order.length = 0;
    const second = await runBacktest(options(d));
    expect(second.nightId).toBe(`${NIGHT}-2`);
    withLedger((ledger) => expect(getBug(ledger, second.nightId, "bt-black-1")?.state).toBe("stopped"));
    expect(getBugIds(second.nightId)).toEqual(["bt-black-1"]);

    // The same error on 2 nights: the third leaves it out, and says why.
    out.length = 0;
    const third = await runBacktest(options(d));
    expect(getBugIds(third.nightId)).toEqual([]);
    expect(run).toBe(2);
    expect(out.join("")).toContain(
      `[bt-black-1] backtest: left out: the same run error on 2 earlier nights (${NIGHT}, ${NIGHT}-2): the full suite could not run at the base 100000000000: no test report (exit 3): ENOENT: no such file or directory, open '<path>'`,
    );
  });

  it("queues again the cases a night stopped on run errors before D54, and leaves that night's rows as they were", async () => {
    // As night 2026-12-21-backtest-ayushks1ngh-black-3 left them: stopped, and the scorer failed on the same baseline.
    const old = "the full suite could not run at the base d078e8eee282: no test report (exit 3): ENOENT: no such file or directory, open '/tmp/hs-junit-HrvWoS/junit.xml'";
    const scores: Record<number, Score> = {
      1: { verdict: "cannot score", detail: `the scorer failed: ${old}`, oracle: [], ourTestAgrees: "n/a", agreeDetail: `the scorer failed: ${old}` },
      2: { verdict: "cannot score", detail: `${ORACLE_CANNOT_RUN}: pytest exited 4`, oracle: [], ourTestAgrees: "n/a", agreeDetail: "no frozen test" },
      3: { verdict: "cannot score", detail: "our fix's diff does not apply at the base: error", oracle: ["t"], ourTestAgrees: "n/a", agreeDetail: "" },
    };
    const before = withLedger((ledger) => {
      const { night } = openBacktestNight(ledger, config.key);
      queueCases(ledger, config, night.id, [1, 2, 3].map(kase));
      for (const n of [1, 2, 3]) {
        moveBug(ledger, night.id, `bt-black-${n}`, "stopped", `error: ${old}`);
        setNote(ledger, night.id, `bt-black-${n}`, "score", scores[n]);
      }
      finishNight(ledger, night.id);
      return ledger.db.prepare("SELECT * FROM bug_notes WHERE night_id = ? ORDER BY bug_id, key").all(night.id);
    });
    const next = await runBacktest(options(deps([1, 2, 3].map(kase))));
    expect(next.nightId).toBe(`${NIGHT}-2`);
    expect(getBugIds(next.nightId)).toEqual(["bt-black-1", "bt-black-2"]);
    expect(scored).toEqual(["bt-black-1", "bt-black-2"]);
    withLedger((ledger) => expect(ledger.db.prepare("SELECT * FROM bug_notes WHERE night_id = ? ORDER BY bug_id, key").all(NIGHT)).toEqual(before));
  });

  it("counts a baseline error the scorer hit as an outside error", async () => {
    const d = deps([kase(1)], {
      score: async () => {
        throw new BaselineError("the full suite could not run at the base 100000000000: timed out after 900 s");
      },
    });
    await runBacktest(options(d));
    withLedger((ledger) => {
      expect(getNote<Score>(ledger, NIGHT, "bt-black-1", "score")?.detail).toBe("the scorer failed: the full suite could not run at the base 100000000000: timed out after 900 s");
      expect(countOutsideErrors(ledger, NIGHT, "baseline", "bt-black-1")).toBe(1);
    });
  });

  it("queues one case per maintainers' fix, but not on account of a case an earlier night settled", async () => {
    const pair = [kase(1), { ...kase(2), pr: 1001 }];
    await runBacktest(options(deps(pair)));
    expect(getBugIds(NIGHT)).toEqual(["bt-black-1"]);
    expect(out.join("")).toContain("[night] backtest: skipping upstream issue 2: its fix, PR 1001, is already a case (issue 1)\n");

    // Bug 1 is not in the next night, so its fix is free for bug 2; the miner is told so.
    let leftOut: ((issue: number) => boolean) | undefined;
    const mine: BacktestDeps["mine"] = async (limit, left) => {
      leftOut = left;
      return pair.slice(0, limit);
    };
    const next = await runBacktest(options(deps([], { mine })));
    expect(getBugIds(next.nightId)).toEqual(["bt-black-2"]);
    expect([1, 2].map((n) => leftOut?.(n))).toEqual([true, false]);
  });

  it("stops a bug that makes no progress", async () => {
    const d = deps([kase(1)], { stepsFor: async () => recordingSteps(() => ({ skipped: true })).steps });
    await runBacktest(options(d, 1));
    withLedger((ledger) => expect(getBug(ledger, NIGHT, "bt-black-1")?.stopReason).toBe("error: the backtest made no progress at queued"));
  });
});

describe("backtestFill", () => {
  it("runs one batch per call, stops starting bugs at the cutoff, and says when everything is scored", async () => {
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const log = (message: string, bugId?: string) => out.push(`[${bugId ?? "night"}] ${message}`);
      const context = { ledger, journal, log, nightId: "the-live-night" };
      const fill = backtestFill(deps([1, 2, 3, 4, 5].map(kase)), 5);
      expect(await fill(context, () => true)).toBe(true);
      expect(scored).toHaveLength(BATCH_SIZE);
      let budget = 1;
      expect(await fill(context, () => budget-- > 0)).toBe(true);
      expect(scored).toHaveLength(4);
      expect(await fill(context, () => true)).toBe(false);
      expect(scored).toEqual(["bt-black-1", "bt-black-2", "bt-black-3", "bt-black-4", "bt-black-5"]);
      expect(out).toContain(`[night] backtest night ${NIGHT}: every bug is scored`);
      expect(out[0]).toBe(`[night] starting backtest night ${NIGHT} to fill the time`);
      const card = buildScorecard(ledger, NIGHT);
      expect(card.totals.attempted).toBe(5);
      expect(scorecardMarkdown(card)).toContain("# Backtest scorecard: ayushks1ngh/black");
    } finally {
      journal.close();
      closeLedger(ledger);
    }
  });

  it("logs a mining failure, waits, and mines again on a later batch", async () => {
    let clock = Date.parse("2026-12-20T21:30:00.000Z");
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(clock) });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const live = startOrResumeNight(ledger, "ayushks1ngh/black", "abc").night.id;
      const log = (message: string, bugId?: string) => out.push(`[${bugId ?? "night"}] ${message}`);
      const context = { ledger, journal, log, nightId: live };
      let failures = 1;
      const d = deps([kase(1)], {
        mine: async (limit) => {
          if (failures-- > 0) {
            throw new Error("GitHub: reading closed issues of psf/black (page 1) failed: fetch failed");
          }
          return [kase(1)].slice(0, limit);
        },
      });
      const fill = backtestFill(d, 5);
      expect(await fill(context, () => true)).toBe("wait");
      expect(out).toContain(
        "[night] backtest: mining past bugs failed; trying again after 2026-12-20T21:35:00.000Z: GitHub: reading closed issues of psf/black (page 1) failed: fetch failed",
      );
      expect(countOutsideErrors(ledger, live, "mining")).toBe(1);
      clock += MINE_AGAIN_MS - 1;
      expect(await fill(context, () => true)).toBe("wait");
      clock += 1;
      // The one past bug is scored in this batch, so the filler is done.
      expect(await fill(context, () => true)).toBe(false);
      expect(scored).toEqual(["bt-black-1"]);
    } finally {
      journal.close();
      closeLedger(ledger);
    }
  });

  it("counts a backtest bug's baseline error in the live night it fills", async () => {
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const live = startOrResumeNight(ledger, "ayushks1ngh/black", "abc").night.id;
      const d = deps([kase(1)], {
        stepsFor: async () => {
          throw new BaselineError("the full suite could not run at the base 100000000000: pytest exited 4");
        },
      });
      expect(await backtestFill(d, 5)({ ledger, journal, log: () => undefined, nightId: live }, () => true)).toBe(false);
      expect(countOutsideErrors(ledger, live, "baseline", "bt-black-1")).toBe(1);
      expect(countOutsideErrors(ledger, NIGHT, "baseline")).toBe(0);
    } finally {
      journal.close();
      closeLedger(ledger);
    }
  });

  it("skips a past bug whose fix is already a case when it fills a live night", async () => {
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const fill = backtestFill(deps([kase(1), { ...kase(2), pr: 1001 }, kase(3)]), 5);
      expect(await fill({ ledger, journal, log: (message) => out.push(message), nightId: "the-live-night" }, () => true)).toBe(false);
      expect(scored).toEqual(["bt-black-1", "bt-black-3"]);
      expect(out).toContain("backtest: skipping upstream issue 2: its fix, PR 1001, is already a case (issue 1)");
    } finally {
      journal.close();
      closeLedger(ledger);
    }
  });

  it("returns false when there is nothing to mine", async () => {
    const ledger = openLedger(join(temp.dir, "night.sqlite"), { now: fixed });
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      const fill = backtestFill(deps([]), 5);
      expect(await fill({ ledger, journal, log: () => undefined, nightId: "the-live-night" }, () => true)).toBe(false);
      expect(buildScorecard(ledger, NIGHT).totals.matches).toEqual({ count: 0, of: 0, percent: null });
      expect(() => buildScorecard(ledger, "nope")).toThrow("night nope is not in the ledger");
    } finally {
      journal.close();
      closeLedger(ledger);
    }
  });
});

/** Every file under `dir`, with its content. */
function tree(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path.slice(dir.length), readFileSync(path, "utf8")];
      }),
  );
}

describe("scorecardDir", () => {
  it.each([
    [undefined, "ayushks1ngh/black", ["backtest-2026-12-20", "backtest-2026-12-20-2"]],
    ["scratch-night", "ayushks1ngh/packaging", ["backtest-2026-12-20-scratch-night", "backtest-2026-12-20-scratch-night-2"]],
    ["scratch", "a/repo-2", ["backtest-2026-12-20-scratch", "backtest-2026-12-20-scratch-2"]],
  ])("names the folder of a first and a second night with tag %s for %s", (tag, key, names) => {
    withLedger((ledger) => {
      const dirs = names.map(() => {
        const { night } = openBacktestNight(ledger, key, tag);
        finishNight(ledger, night.id);
        return scorecardDir(night, "runs");
      });
      expect(dirs).toEqual(names.map((name) => join("runs", name)));
    });
  });

  it("refuses a night id that does not name its target", () => {
    const night = { id: "2026-12-20-x", target: "backtest:a/b", baseSha: "history", startedAt: "2026-12-20T21:30:00.000Z", status: "running" as const };
    expect(() => scorecardDir(night)).toThrow("night id 2026-12-20-x does not name backtest:a/b on 2026-12-20");
  });
});

describe("a scorecard whose bugs share a maintainers' fix", () => {
  /** A night as one before D63 left it: each case queued and scored, bugs sharing a PR included. */
  const cardOf = (cases: { n: number; pr: number; score?: Score }[]) =>
    withLedger((ledger) => {
      const { night } = openBacktestNight(ledger, config.key);
      queueCases(ledger, config, night.id, cases.map(({ n, pr }) => ({ ...kase(n), pr })));
      for (const { n, score } of cases) {
        if (score !== undefined) {
          setNote(ledger, night.id, `bt-black-${n}`, "score", score);
        }
      }
      return buildScorecard(ledger, night.id);
    });
  const [match, differs, noFix] = [VERDICT_OF[1], VERDICT_OF[2], VERDICT_OF[3]] as [Score, Score, Score];
  const tableRows = (md: string) => md.split("\n").filter((line) => line.startsWith("| bt-"));

  it("marks them, counts distinct fixes in one more line, and keeps every other line", () => {
    const card = cardOf([
      { n: 1, pr: 50, score: match },
      { n: 2, pr: 50, score: match },
      { n: 3, pr: 51, score: differs },
      { n: 4, pr: 52, score: noFix },
    ]);
    expect(card.totals.matches).toEqual({ count: 2, of: 3, percent: 67 });
    expect(card.totals.distinctFixes).toEqual({ count: 3, matches: { count: 1, of: 2, percent: 50 } });
    expect(card.rows.map((row) => row.sharesFixWith)).toEqual([["bt-black-2"], ["bt-black-1"], undefined, undefined]);

    const md = scorecardMarkdown(card);
    expect(md).toContain("\n- Distinct maintainers' fixes: 3; matches over distinct fixes: 1 of 2\n");
    expect(md).toContain("\n- bt-black-1 shares its fix with bt-black-2 (upstream PR 50)\n- bt-black-2 shares its fix with bt-black-1 (upstream PR 50)\n");
    expect(md).toContain("- Our fix passes the maintainers' own tests: 2 of 3 (67%) of the fixes the scorer could grade");
    expect(tableRows(md)).toHaveLength(4);
    expect(tableRows(md)[1]).toBe("| bt-black-2 | [2](https://github.com/psf/black/issues/2) Past bug 2 | none | no | no | matches maintainers: pass | yes | $0.0000 |");
  });

  it("counts a fix whose graded bugs disagree as no match, and ignores bugs that were not graded", () => {
    const card = cardOf([
      { n: 1, pr: 50, score: match },
      { n: 2, pr: 50, score: differs },
      { n: 3, pr: 51, score: match },
      { n: 4, pr: 51, score: noFix },
      { n: 5, pr: 52, score: noFix },
    ]);
    expect(card.totals.distinctFixes).toEqual({ count: 3, matches: { count: 1, of: 2, percent: 50 } });
  });

  it("marks a bug not scored yet, but adds the totals line only once two scored bugs share a fix", () => {
    const card = cardOf([{ n: 1, pr: 50, score: match }, { n: 2, pr: 50 }]);
    expect(card.totals).not.toHaveProperty("distinctFixes");
    const md = scorecardMarkdown(card);
    expect(md).toContain("bt-black-2 shares its fix with bt-black-1");
    expect(md).not.toContain("Distinct maintainers' fixes");
  });

  it("says nothing new when every bug has its own fix", () => {
    const card = cardOf([{ n: 1, pr: 50, score: match }, { n: 2, pr: 51, score: differs }]);
    expect(card.totals).not.toHaveProperty("distinctFixes");
    expect(card.rows.some((row) => "sharesFixWith" in row)).toBe(false);
    expect(scorecardMarkdown(card)).not.toMatch(/share|Distinct/);
  });
});

describe("npm run scorecard", () => {
  it("rewrites only the scorecard files, from the corrected costs, and returns 2 for anything but a backtest night", async () => {
    await runBacktest(options(deps([1, 2, 3, 4].map(kase))));
    // Two runs of one resumed session, recorded before D51 as the session's running totals.
    const live = withLedger((ledger) => {
      const insert = ledger.db.prepare(
        `INSERT INTO tirion_runs (night_id, bug_id, step, session_id, exit_code, exit_classification, cost_usd_micros, permission_decisions, at)
         VALUES (?, 'bt-black-1', ?, 's-1', 0, 'success', ?, 0, ?)`,
      );
      insert.run(NIGHT, "reproduce", 1_000_000, "2026-12-20T21:40:00.000Z");
      insert.run(NIGHT, "fix-1", 1_500_000, "2026-12-20T21:45:00.000Z");
      return startOrResumeNight(ledger, "ayushks1ngh/black", "abc").night.id;
    });
    const runs = join(temp.dir, "runs");
    const card = join(runs, "backtest-2026-12-20");
    const before = tree(runs);
    const messages: string[] = [];
    const cli = { ledgerPath: join(temp.dir, "night.sqlite"), runsDir: runs, out: (t: string) => messages.push(t), err: (t: string) => messages.push(t) };

    expect(scorecardMain(["--night", NIGHT], cli)).toBe(0);
    expect(messages[0]).toContain(`scorecard written to ${join(card, "scorecard.md")}`);
    const after = tree(runs);
    expect(new Set(Object.keys(after))).toEqual(new Set(Object.keys(before)));
    const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
    expect(new Set(changed)).toEqual(new Set(["/backtest-2026-12-20/scorecard.json", "/backtest-2026-12-20/scorecard.md"]));
    const json = JSON.parse(readFileSync(join(card, "scorecard.json"), "utf8"));
    expect(json.rows.find((row: { id: string }) => row.id === "bt-black-1").costUsd).toBe(1.5);
    expect(json.totals.costUsd).toBe(3.5);
    const md = readFileSync(join(card, "scorecard.md"), "utf8");
    expect(md).toContain("- Estimated Tirion cost: $3.5000");
    expect(md).toContain(COST_NOTE);
    // Run again: the same files, the same content.
    expect(scorecardMain(["--night", NIGHT], cli)).toBe(0);
    expect(tree(runs)).toEqual(after);

    messages.length = 0;
    expect(scorecardMain([], cli)).toBe(2);
    expect(messages[0]).toContain(SCORECARD_USAGE);
    expect(scorecardMain(["--night", "--x"], cli)).toBe(2);
    expect(scorecardMain(["--night", "nope"], cli)).toBe(2);
    expect(messages.at(-1)).toContain("night nope is not in the ledger");
    expect(scorecardMain(["--night", live], cli)).toBe(2);
    expect(messages.at(-1)).toContain("is not a backtest night");
    expect(tree(runs)).toEqual(after);
  });
});
