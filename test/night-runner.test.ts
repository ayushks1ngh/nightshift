import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, getBug, openLedger } from "../src/ledger/index.js";
import { runNight, type NightOptions } from "../src/night-runner.js";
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
    });
    expect(calls).toHaveLength(12);
    const file = readFileSync(join(temp.dir, "runs", summary.nightId, "night-shift.log"), "utf8");
    expect(file).toBe(out.join(""));
    expect(out[0]).toBe(
      "2026-12-20T21:30:00.000Z [night] starting night 2026-12-20-octocat-hello-world for octocat/hello-world at base abc123\n",
    );
    expect(out).toContain("2026-12-20T21:30:00.000Z [2] publish done, now pr_open\n");
    expect(out.at(-1)).toBe("2026-12-20T21:30:00.000Z [night] work lane idle; 2 pr_open\n");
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
    expect(calls.filter((c) => c.startsWith("2:"))).toHaveLength(6);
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
    expect(calls.slice(5)).toEqual(["1:publish", ...["triage", "reproduce", "verify", "locate", "fix", "publish"].map((s) => `2:${s}`), "1:publish"]);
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

  it("logs a night without bugs", async () => {
    const summary = await runNight(options(recordingSteps().steps, { bugs: [] }));
    expect(summary.finished).toBe(true);
    expect(out.at(-1)).toBe("2026-12-20T21:30:00.000Z [night] work lane idle; no bugs; night finished\n");
  });
});
