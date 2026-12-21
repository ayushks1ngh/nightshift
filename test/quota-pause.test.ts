// The night pauses when Tirion reports the model quota used up, with an injected clock and the fake Tirion.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, getBug, listEvents, listQuotaPauses, moveBug, openLedger, openQuotaPause, unfinishedBugs } from "../src/ledger/index.js";
import { localTime } from "../src/log.js";
import { runNight, type NightOptions } from "../src/night-runner.js";
import type { StepFns, StepResult } from "../src/omega/bug-workflow.js";
import { runTirion } from "../src/tirion/runner.js";
import { recordingSteps, tempDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-tirion.mjs", import.meta.url));
const START = Date.parse("2026-12-20T21:30:00.000Z");
const MIN = 60_000;

let temp: ReturnType<typeof tempDir>;
let work: string;
let out: string[];
let clock: number;
let sleeps: number[];

beforeEach(() => {
  temp = tempDir("quota-");
  work = join(temp.dir, "tirion");
  mkdirSync(work);
  writeFileSync(
    join(work, "schema.json"),
    JSON.stringify({ type: "object", properties: { color: { type: "string" } }, required: ["color"], additionalProperties: false }),
  );
  out = [];
  clock = START;
  sleeps = [];
});

afterEach(() => temp.remove());

/** The fake Tirion's scenario: the quota runs out on its first launch and resets at `resetsAtMs`. */
function quotaOnce(resetsAtMs: number): void {
  writeFileSync(join(work, "fake-tirion.json"), JSON.stringify({ scenario: "quota-then-success", resetsAtMs }));
}

/** Steps whose reproduce step for `bugId` launches the fake Tirion in the bug's session. */
function stepsWithTirion(bugId: string) {
  return recordingSteps(async (name, id): Promise<StepResult | undefined> => {
    if (name === "reproduce" && id === bugId) {
      await runTirion({
        cwd: work,
        sessionId: `hs-night-${id}`,
        prompt: "write the test",
        schemaPath: join(work, "schema.json"),
        answerMode: "native",
        timeoutSec: 30,
        log: () => undefined,
        command: process.execPath,
        prefixArgs: [FAKE],
        procRoot: join(temp.dir, "no-proc"),
      });
    }
    return undefined;
  });
}

const tirionCalls = () =>
  readFileSync(join(work, "fake-tirion-calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { argv: string[] }).argv);

function options(steps: StepFns, extra: Partial<NightOptions> = {}): NightOptions {
  return {
    target: "octocat/hello-world",
    baseSha: "abc123",
    bugs: [{ id: "1", title: "one" }],
    steps,
    ledgerPath: join(temp.dir, "night.sqlite"),
    journalPath: join(temp.dir, "journal.sqlite"),
    now: () => new Date(clock),
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    log: { runsDir: join(temp.dir, "runs"), now: () => new Date(clock), write: (text) => out.push(text) },
    ...extra,
  };
}

function withLedger<T>(work: (ledger: ReturnType<typeof openLedger>) => T): T {
  const ledger = openLedger(join(temp.dir, "night.sqlite"));
  try {
    return work(ledger);
  } finally {
    closeLedger(ledger);
  }
}

describe("a model quota pause", () => {
  it("pauses on reproduce, keeps polling the gate, then resumes the same bug and step in the same session", async () => {
    const reset = START + 224 * MIN;
    const resumeAt = reset + 2 * MIN;
    quotaOnce(reset);
    const { steps, calls } = stepsWithTirion("2");
    const gateTimes: number[] = [];
    let tick: () => void = () => undefined;
    const summary = await runNight(
      options(steps, {
        bugs: [
          { id: "1", title: "one" },
          { id: "2", title: "two" },
        ],
        pollMs: 10 * MIN,
        every: (_ms, fn) => {
          tick = fn;
          return () => undefined;
        },
        sleep: async (ms) => {
          if (sleeps.length === 0) {
            tick();
          }
          sleeps.push(ms);
          clock += ms;
        },
        // The gate passes a PR once the pause is over, so bug 1's PR is still waiting during it.
        gate: async ({ ledger, nightId }) => {
          gateTimes.push(clock);
          if (clock < resumeAt) {
            return;
          }
          for (const bug of unfinishedBugs(ledger, nightId).filter((b) => b.state === "pr_open")) {
            moveBug(ledger, nightId, bug.id, "gate_passed");
            moveBug(ledger, nightId, bug.id, "ready_for_review");
          }
        },
      }),
    );
    expect(summary.states).toEqual({ "1": "ready_for_review", "2": "ready_for_review" });
    expect(summary.finished).toBe(true);
    // Triage is not repeated; the reproduce step that hit the quota runs again.
    expect(calls.filter((c) => c.startsWith("2:"))).toEqual(
      ["triage", "reproduce", "reproduce", "verify", "locate", "fix", "challenge", "publish"].map((s) => `2:${s}`),
    );
    const launches = tirionCalls();
    expect(launches).toHaveLength(2);
    for (const argv of launches) {
      expect(argv.slice(2, 5)).toEqual(["--session-id", "hs-night-2", "--resume-existing"]);
    }
    // Slept in steps of at most the poll interval, up to the reset time plus 2 minutes.
    expect(sleeps.every((ms) => ms <= 10 * MIN)).toBe(true);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(226 * MIN);
    expect(gateTimes.filter((t) => t > START && t < resumeAt).length).toBeGreaterThan(10);
    const text = out.join("");
    expect(text).toContain(`[2] model quota exhausted; pausing until ${localTime(new Date(resumeAt))}\n`);
    expect(text).toContain(`heartbeat: 1 pr_open, 1 triaged; paused for the model quota until ${localTime(new Date(resumeAt))}\n`);
    expect(text).toContain("[night] model quota pause over; resuming bug 2\n");
    withLedger((ledger) => {
      const [pause, ...more] = listQuotaPauses(ledger, summary.nightId);
      expect(more).toEqual([]);
      expect(pause).toMatchObject({
        bugId: "2",
        resetsAt: new Date(reset).toISOString(),
        resumeAt: new Date(resumeAt).toISOString(),
        at: new Date(START).toISOString(),
        endedAt: new Date(resumeAt).toISOString(),
        endsNight: false,
      });
      expect(listEvents(ledger, summary.nightId).some((e) => e.to === "stopped")).toBe(false);
    });
    expect(readFileSync(summary.report, "utf8")).toContain("- Model quota pauses: 1 (226 min paused)");
  });

  it("ends the night cleanly when the quota resets after the night's stop time", async () => {
    const reset = START + 3 * 60 * MIN;
    quotaOnce(reset);
    const { steps, calls } = stepsWithTirion("1");
    const summary = await runNight(options(steps, { deadline: new Date(START + 2 * 60 * MIN) }));
    expect(summary).toMatchObject({ states: { "1": "triaged" }, finished: false });
    expect(calls).toEqual(["1:triage", "1:reproduce"]);
    expect(sleeps).toEqual([]);
    const text = out.join("");
    expect(text).toContain(`[1] model quota exhausted; it resets at ${localTime(new Date(reset))}, after the night's stop time`);
    expect(text).toContain("ending the night\n");
    const report = readFileSync(summary.report, "utf8");
    expect(report).toContain("- Model quota pauses: 1 (0 min paused)");
    expect(report).toContain(
      `- Ended early: the model quota ran out at ${new Date(START).toISOString()} and resets at ${new Date(reset).toISOString()}, after the night's stop time`,
    );
    withLedger((ledger) => {
      expect(getBug(ledger, summary.nightId, "1")?.stopReason).toBeUndefined();
      expect(openQuotaPause(ledger, summary.nightId)).toBeUndefined();
    });
  });

  it("keeps waiting for the stored reset time after being killed during the pause", async () => {
    const reset = START + 60 * MIN;
    const resumeAt = reset + 2 * MIN;
    quotaOnce(reset);
    const killed = stepsWithTirion("1");
    await expect(
      runNight(
        options(killed.steps, {
          sleep: async () => {
            throw new Error("killed");
          },
        }),
      ),
    ).rejects.toThrow("killed");
    withLedger((ledger) => {
      expect(openQuotaPause(ledger, "2026-12-20-octocat-hello-world")?.resumeAt).toBe(new Date(resumeAt).toISOString());
    });

    clock = START + 30 * MIN;
    const order: string[] = [];
    const again = recordingSteps((name, bugId) => {
      order.push(`${bugId}:${name}`);
      return undefined;
    });
    const summary = await runNight(
      options(again.steps, {
        pollMs: 30 * MIN,
        sleep: async (ms) => {
          order.push(`sleep ${ms / MIN}`);
          clock += ms;
        },
      }),
    );
    // Waited the 32 minutes left before starting anything, then went on with reproduce.
    expect(order.slice(0, 3)).toEqual(["sleep 30", "sleep 2", "1:reproduce"]);
    expect(summary.states).toEqual({ "1": "pr_open" });
    expect(out.join("")).toContain(`[1] resuming a model quota pause; waiting until ${localTime(new Date(resumeAt))}\n`);
    withLedger((ledger) => {
      const pauses = listQuotaPauses(ledger, summary.nightId);
      expect(pauses).toHaveLength(1);
      expect(pauses[0]?.endedAt).toBe(new Date(resumeAt).toISOString());
    });
    expect(readFileSync(summary.report, "utf8")).toContain("- Model quota pauses: 1 (62 min paused)");
  });
});
