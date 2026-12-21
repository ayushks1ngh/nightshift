import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, getBug, listCarriedOver, openLedger, outsideErrorCounts } from "../src/ledger/index.js";
import { HttpError, withRetry } from "../src/net/retry.js";
import { MAX_OUTSIDE_DEFERRALS, runNight, type NightOptions } from "../src/night-runner.js";
import type { StepFns } from "../src/omega/bug-workflow.js";
import { EffectClaimedError } from "../src/omega/effects.js";
import { recordingSteps, tempDir } from "./helpers.js";

const fixed = () => new Date("2026-12-20T21:30:00.000Z");
const BUGS = [
  { id: "1", title: "one" },
  { id: "2", title: "two" },
];

let temp: ReturnType<typeof tempDir>;
let out: string[];

beforeEach(() => {
  temp = tempDir("night-");
  out = [];
});

afterEach(() => {
  temp.remove();
});

function options(steps: StepFns, extra: Partial<NightOptions> = {}): NightOptions {
  return {
    target: "octocat/hello-world",
    baseSha: "abc123",
    bugs: BUGS,
    steps,
    ledgerPath: join(temp.dir, "night.sqlite"),
    journalPath: join(temp.dir, "journal.sqlite"),
    log: { runsDir: join(temp.dir, "runs"), now: fixed, write: (text) => out.push(text) },
    ...extra,
  };
}

describe("runNight", () => {
  it("runs every bug and logs to stdout and the night's log file", async () => {
    const { steps, calls } = recordingSteps();
    const summary = await runNight(options(steps));
    expect(summary).toEqual({
      nightId: "2026-12-20-octocat-hello-world",
      baseSha: "abc123",
      resumed: false,
      states: { "1": "pr_open", "2": "pr_open" },
      finished: false,
      report: join(temp.dir, "runs", "2026-12-20-octocat-hello-world", "morning-report.md"),
    });
    expect(calls).toHaveLength(14);
    const file = readFileSync(join(temp.dir, "runs", summary.nightId, "night-shift.log"), "utf8");
    expect(file).toBe(out.join(""));
    expect(out[0]).toBe(
      "2026-12-20T21:30:00.000Z [night] starting night 2026-12-20-octocat-hello-world for octocat/hello-world at base abc123\n",
    );
    expect(out).toContain("2026-12-20T21:30:00.000Z [2] publish done, now pr_open\n");
    expect(out.at(-2)).toBe("2026-12-20T21:30:00.000Z [night] work lane idle; 2 pr_open\n");
    expect(out.at(-1)).toBe(`2026-12-20T21:30:00.000Z [night] morning report: ${summary.report}\n`);
    expect(readFileSync(summary.report, "utf8")).toContain("**2 bugs read**");
  });

  it("logs each bug an earlier night worked on and keeps those left out for the report, once", async () => {
    const history = [
      { bugId: "9", title: "nine", fromNight: "2026-12-19-octocat-hello-world", queue: false, reason: "fork PR #1 waiting for a person" },
      { bugId: "1", title: "one", fromNight: "2026-12-19-octocat-hello-world", queue: true, reason: "one new attempt" },
    ];
    const summary = await runNight(options(recordingSteps().steps, { history, nightTag: "scratch-demo" }));
    expect(summary.nightId).toBe("2026-12-20-scratch-demo-octocat-hello-world");
    expect(out).toContain("2026-12-20T21:30:00.000Z [9] not queued: fork PR #1 waiting for a person\n");
    expect(out).toContain("2026-12-20T21:30:00.000Z [1] queued again: one new attempt\n");
    expect(out).toContain("2026-12-20T21:30:00.000Z [night] carried over 1 bug(s) from earlier nights\n");
    const report = readFileSync(summary.report, "utf8");
    expect(report).toContain("| 9 | nine | 2026-12-19-octocat-hello-world | unknown | fork PR #1 waiting for a person |");
    await runNight(options(recordingSteps().steps, { history }));
    const ledger = openLedger(join(temp.dir, "night.sqlite"));
    try {
      expect(listCarriedOver(ledger, summary.nightId)).toHaveLength(1);
    } finally {
      closeLedger(ledger);
    }
  });

  it("stops a bug that throws and goes on with the next", async () => {
    const { steps, calls } = recordingSteps((name, bugId) => {
      if (bugId === "1" && name === "verify") {
        throw new Error("disk full");
      }
      return undefined;
    });
    const summary = await runNight(options(steps));
    expect(summary.states).toEqual({ "1": "stopped", "2": "pr_open" });
    expect(calls.filter((c) => c.startsWith("2:"))).toHaveLength(7);
    const ledger = openLedger(join(temp.dir, "night.sqlite"));
    try {
      expect(getBug(ledger, summary.nightId, "1")?.stopReason).toMatch(/^error: workflow failed: .*disk full/);
    } finally {
      closeLedger(ledger);
    }
  });

  it("resumes the same night, keeps its base commit and repeats nothing", async () => {
    await runNight(options(recordingSteps().steps));
    const again = recordingSteps();
    const summary = await runNight(options(again.steps, { baseSha: "def456" }));
    expect(summary.resumed).toBe(true);
    expect(summary.baseSha).toBe("abc123");
    expect(again.calls).toEqual([]);
    expect(out).toContain("2026-12-20T21:30:00.000Z [night] keeping the night's base abc123; ignoring def456\n");
    expect(out).toContain("2026-12-20T21:30:00.000Z [night] queued 0 new bug(s)\n");
  });

  it("finishes the night when every bug is final, so the next run starts a new one", async () => {
    const stopAll = recordingSteps(() => ({ stop: "not a bug" }));
    const first = await runNight(options(stopAll.steps));
    expect(first.finished).toBe(true);
    expect(first.states).toEqual({ "1": "stopped", "2": "stopped" });
    const second = await runNight(options(recordingSteps().steps, { baseSha: "def456" }));
    expect(second).toMatchObject({ nightId: "2026-12-20-octocat-hello-world-2", baseSha: "def456", resumed: false });
  });

  it("defers a bug whose effect is still claimed, runs the rest first, and retries it once the lease is over", async () => {
    let clock = Date.parse("2026-12-20T21:30:00.000Z");
    let claimed = true;
    const { steps, calls } = recordingSteps((name, bugId) => {
      if (bugId === "1" && name === "publish" && claimed) {
        claimed = false;
        throw new EffectClaimedError("effect open-pr of n/1 failed: claimed", new Date(clock + 180_000).toISOString());
      }
      return undefined;
    });
    const sleeps: number[] = [];
    const summary = await runNight(
      options(steps, {
        now: () => new Date(clock),
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      }),
    );
    expect(summary.states).toEqual({ "1": "pr_open", "2": "pr_open" });
    // Bug 1 waited at `fixed` while bug 2 ran, then only its publish step ran again.
    expect(calls.slice(6)).toEqual(["1:publish", ...["triage", "reproduce", "verify", "locate", "fix", "challenge", "publish"].map((s) => `2:${s}`), "1:publish"]);
    // The wait is in steps of at most the poll interval, until the lease is over.
    expect(sleeps.every((ms) => ms <= 30_000)).toBe(true);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(180_000);
    expect(out.join("")).toContain("[1] deferred until 2026-12-20T21:33:00.000Z, staying fixed");
    expect(out.join("")).toContain("[1] retrying after a deferral");
    const ledger = openLedger(join(temp.dir, "night.sqlite"));
    try {
      expect(getBug(ledger, summary.nightId, "1")?.deferredUntil).toBeUndefined();
    } finally {
      closeLedger(ledger);
    }
  });

  describe("outside errors", () => {
    // A step whose outside call fails on the network every time, after its own retries (that never wait).
    const failingCall = () => withRetry("GitHub: reading", () => Promise.reject(new TypeError("fetch failed")), { sleep: async () => undefined });

    function clocked(steps: StepFns) {
      let clock = Date.parse("2026-12-20T21:30:00.000Z");
      return options(steps, {
        now: () => new Date(clock),
        sleep: async (ms) => {
          clock += ms;
        },
      });
    }

    function counts(nightId: string) {
      const ledger = openLedger(join(temp.dir, "night.sqlite"));
      try {
        return { counts: outsideErrorCounts(ledger, nightId), bug: getBug(ledger, nightId, "1") };
      } finally {
        closeLedger(ledger);
      }
    }

    it("defers a bug whose step failed on a transient outside error, runs the rest, then resumes it", async () => {
      let failures = 1;
      const { steps, calls } = recordingSteps(async (name, bugId) => {
        if (bugId === "1" && name === "publish" && failures-- > 0) {
          await failingCall();
        }
        return undefined;
      });
      const summary = await runNight(clocked(steps));
      expect(summary.states).toEqual({ "1": "pr_open", "2": "pr_open" });
      expect(calls.filter((c) => c === "1:publish")).toHaveLength(2);
      const text = out.join("");
      expect(text).toContain("[1] GitHub: reading: try 1 of 5 failed: fetch failed; trying again in 2 s");
      expect(text).toContain("[1] outside error; deferred until 2026-12-20T21:40:00.000Z, staying fixed");
      const { counts: n } = counts(summary.nightId);
      expect(n).toEqual({ retried: 4, deferred: 1, stopped: 0, mining: 0, gate: 0, baseline: 0 });
      expect(readFileSync(summary.report, "utf8")).toContain(
        "- Outside errors: 4 call(s) retried, 1 bug deferral(s), 0 bug(s) stopped, 0 mining failure(s), 0 gate check(s) failed, 0 baseline error(s)",
      );
    });

    it(`stops the bug once it was deferred ${MAX_OUTSIDE_DEFERRALS} times, and the night goes on`, async () => {
      const { steps, calls } = recordingSteps(async (name, bugId) => {
        if (bugId === "1" && name === "triage") {
          await failingCall();
        }
        return undefined;
      });
      const summary = await runNight(clocked(steps));
      expect(summary.states).toEqual({ "1": "stopped", "2": "pr_open" });
      expect(calls.filter((c) => c === "1:triage")).toHaveLength(MAX_OUTSIDE_DEFERRALS + 1);
      const { counts: n, bug } = counts(summary.nightId);
      expect(n).toMatchObject({ deferred: MAX_OUTSIDE_DEFERRALS, stopped: 1 });
      expect(bug?.stopReason).toMatch(/^error: .*fetch failed/);
    });

    it("stops a bug at once on an outside error that is not transient", async () => {
      const { steps } = recordingSteps(async (name, bugId) => {
        if (bugId === "1" && name === "triage") {
          await withRetry("GitHub: reading", () => Promise.reject(new HttpError("GitHub: reading failed: HTTP 404", 404)));
        }
        return undefined;
      });
      const summary = await runNight(clocked(steps));
      expect(summary.states).toEqual({ "1": "stopped", "2": "pr_open" });
      expect(counts(summary.nightId).counts).toMatchObject({ deferred: 0, stopped: 1 });
    });
  });

  it("stops a bug the work lane cannot move", async () => {
    const { steps } = recordingSteps(() => ({ skipped: true }));
    const summary = await runNight(options(steps, { bugs: [{ id: "1", title: "one" }] }));
    const ledger = openLedger(join(temp.dir, "night.sqlite"));
    try {
      expect(summary.states).toEqual({ "1": "stopped" });
      expect(getBug(ledger, summary.nightId, "1")?.stopReason).toBe("error: the work lane made no progress at queued");
    } finally {
      closeLedger(ledger);
    }
  });

  describe("with a deadline", () => {
    const START = Date.parse("2026-12-20T21:30:00.000Z");
    const DEADLINE = new Date(START + 6 * 3_600_000);

    function clocked() {
      const state = { now: START };
      const extra: Partial<NightOptions> = {
        now: () => new Date(state.now),
        sleep: async (ms) => {
          state.now += ms;
        },
        log: { runsDir: join(temp.dir, "runs"), now: () => new Date(state.now), write: (text) => out.push(text) },
      };
      return { state, extra };
    }

    it("works the live queue, fills with batches, idles to 20 min before the deadline, then writes the report", async () => {
      const { state, extra } = clocked();
      let tick: () => void = () => undefined;
      let stopped = false;
      const fills: string[] = [];
      const summary = await runNight(
        options(recordingSteps().steps, {
          ...extra,
          deadline: DEADLINE,
          pollMs: 600_000,
          every: (ms, fn) => {
            expect(ms).toBe(600_000);
            tick = fn;
            return () => {
              stopped = true;
            };
          },
          fill: async (_context, canStart) => {
            expect(canStart()).toBe(true);
            tick();
            fills.push(new Date(state.now).toISOString());
            state.now += 3_600_000;
            return fills.length < 3;
          },
        }),
      );
      expect(summary).toMatchObject({ states: { "1": "pr_open", "2": "pr_open" }, finished: false, deadline: DEADLINE.toISOString() });
      expect(fills).toEqual(["2026-12-20T21:30:00.000Z", "2026-12-20T22:30:00.000Z", "2026-12-20T23:30:00.000Z"]);
      // Idle after the third batch, until the cutoff 20 minutes before the deadline.
      expect(state.now).toBe(DEADLINE.getTime() - 20 * 60_000);
      expect(stopped).toBe(true);
      const text = out.join("");
      expect(text).toContain("[night] deadline 2026-12-21T03:30:00.000Z; no new work after 2026-12-21T03:10:00.000Z\n");
      expect(text).toContain("[night] heartbeat: 2 pr_open; 360 min to the deadline\n");
      expect(text).toContain("[night] heartbeat: 2 pr_open; 300 min to the deadline\n");
      expect(text).toContain("[night] nothing left to fill the night with\n");
      expect(text).toContain("2026-12-21T03:10:00.000Z [night] less than 20 min to the deadline: starting no new work\n");
      expect(readFileSync(summary.report, "utf8")).toContain("- Deadline: 2026-12-21T03:30:00.000Z");
    });

    it("waits a poll when the filler has nothing to do yet, then calls it again", async () => {
      const { state, extra } = clocked();
      const answers: (boolean | "wait")[] = ["wait", "wait", true, false];
      const fills: number[] = [];
      await runNight(
        options(recordingSteps().steps, {
          ...extra,
          deadline: DEADLINE,
          pollMs: 600_000,
          fill: async () => {
            fills.push(state.now);
            return answers.shift() ?? false;
          },
        }),
      );
      expect(fills).toHaveLength(4);
      // Each "wait" is followed by a poll's sleep before the next call.
      expect(fills[1]).toBeGreaterThanOrEqual((fills[0] as number) + 600_000);
      expect(out.join("").match(/nothing left to fill the night with/g)).toHaveLength(1);
    });

    it("starts no bug after the cutoff, and a restart keeps the first deadline", async () => {
      const { state, extra } = clocked();
      const { steps, calls } = recordingSteps((name) => {
        if (name === "publish") {
          state.now += 3 * 3_600_000;
        }
        return undefined;
      });
      const first = await runNight(options(steps, { ...extra, deadline: DEADLINE }));
      // Bug 1 took 3 h, bug 2 another 3 h: past the cutoff, so nothing else ran and the night stays open.
      expect(first.states).toEqual({ "1": "pr_open", "2": "pr_open" });
      const more = [...BUGS, { id: "3", title: "three" }];
      state.now = START + 30 * 60_000;
      calls.length = 0;
      const second = await runNight(options(steps, { ...extra, bugs: more, deadline: new Date(START + 12 * 3_600_000) }));
      expect(second).toMatchObject({ resumed: true, deadline: DEADLINE.toISOString() });
      expect(out.join("")).toContain("[night] deadline 2026-12-21T03:30:00.000Z (kept from the ledger); no new work after 2026-12-21T03:10:00.000Z\n");
      // Before the cutoff, so the new bug 3 ran; then the night idled to the cutoff.
      expect(calls).toEqual(["3:triage", "3:reproduce", "3:verify", "3:locate", "3:fix", "3:challenge", "3:publish"]);
      state.now = DEADLINE.getTime() - 60_000;
      const third = await runNight(options(steps, { ...extra, bugs: [...more, { id: "4", title: "four" }] }));
      expect(third.states["4"]).toBe("queued");
      expect(third.deadline).toBe(DEADLINE.toISOString());
    });
  });

  it("logs a night without bugs", async () => {
    const summary = await runNight(options(recordingSteps().steps, { bugs: [] }));
    expect(summary.finished).toBe(true);
    expect(out.at(-2)).toBe("2026-12-20T21:30:00.000Z [night] work lane idle; no bugs; night finished\n");
  });
});
