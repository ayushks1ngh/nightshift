import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLedger,
  enqueueBugs,
  getBug,
  listEvents,
  loadCheckpoint,
  openLedger,
  saveCheckpoint,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { resumeBug, runBug, type BugRunDeps, type StepFns } from "../src/omega/bug-workflow.js";
import { openJournal, type Journal } from "../src/omega/effects.js";
import { recordingSteps, tempDir } from "./helpers.js";

const BUG = { id: "b1", title: "it breaks" };

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let journal: Journal & { close(): void };
let nightId: string;
let lines: string[];

beforeEach(async () => {
  temp = tempDir("workflow-");
  ledger = openLedger(join(temp.dir, "night.sqlite"));
  journal = await openJournal(join(temp.dir, "journal.sqlite"));
  nightId = startOrResumeNight(ledger, "o/r", "base").night.id;
  enqueueBugs(ledger, nightId, [BUG]);
  lines = [];
});

afterEach(() => {
  journal.close();
  closeLedger(ledger);
  temp.remove();
});

function deps(steps: StepFns): BugRunDeps {
  return { ledger, journal, nightId, steps, log: (message, bugId) => lines.push(`[${bugId}] ${message}`) };
}

const states = () => listEvents(ledger, nightId).map((e) => e.to);

describe("runBug", () => {
  it("takes a bug through every step and records each state", async () => {
    const seen: unknown[] = [];
    const { steps, calls } = recordingSteps();
    const fix = steps.fix;
    const spy: StepFns = {
      ...steps,
      fix: async (context) => {
        seen.push(context.previous);
        return fix(context);
      },
    };
    expect(await runBug(deps(spy), BUG)).toBe("pr_open");
    expect(calls).toEqual(["b1:triage", "b1:reproduce", "b1:verify", "b1:locate", "b1:fix", "b1:challenge", "b1:publish"]);
    expect(seen).toEqual([{ bugId: "b1", triage: "b1", reproduce: "b1", verify: "b1", locate: "b1" }]);
    expect(states()).toEqual(["triaged", "reproduced", "verified", "located", "fixed", "pr_open"]);
    expect(loadCheckpoint(ledger, nightId, "b1")).toMatchObject({ phase: "finished" });
    expect(lines).toContain("[b1] fix done, now fixed");
  });

  it("stops the bug and ends the workflow when a step says stop", async () => {
    const { steps, calls } = recordingSteps((name) => (name === "reproduce" ? { stop: "not reproducible" } : undefined));
    expect(await runBug(deps(steps), BUG)).toBe("stopped");
    expect(calls).toEqual(["b1:triage", "b1:reproduce"]);
    expect(getBug(ledger, nightId, "b1")?.stopReason).toBe("not reproducible");
    expect(lines).toContain("[b1] stopped at reproduce: not reproducible");
  });

  it("skips located when the bug is not a regression", async () => {
    const { steps } = recordingSteps((name) => (name === "locate" ? { skipped: true } : undefined));
    expect(await runBug(deps(steps), BUG)).toBe("pr_open");
    expect(states()).toEqual(["triaged", "reproduced", "verified", "fixed", "pr_open"]);
    expect(lines).toContain("[b1] locate skipped");
  });

  it("throws when a step throws", async () => {
    const { steps } = recordingSteps((name) => {
      if (name === "verify") {
        throw new Error("test runner crashed");
      }
      return undefined;
    });
    await expect(runBug(deps(steps), BUG)).rejects.toThrow(/workflow failed: .*test runner crashed/);
    expect(getBug(ledger, nightId, "b1")?.state).toBe("reproduced");
  });

  it("throws when a step makes a move the states forbid", async () => {
    const { steps } = recordingSteps((name) => (name === "triage" ? { skipped: true } : undefined));
    await expect(runBug(deps(steps), BUG)).rejects.toThrow("cannot move from queued to reproduced");
  });
});

describe("resumeBug", () => {
  it("runs from the start without a checkpoint", async () => {
    const { steps, calls } = recordingSteps();
    expect(await resumeBug(deps(steps), BUG)).toBe("pr_open");
    expect(calls).toHaveLength(7);
  });

  it("re-runs only the step that was running, even when its state was already recorded", async () => {
    let afterLocate: unknown;
    const first = recordingSteps((name) => {
      if (name === "fix") {
        afterLocate = loadCheckpoint(ledger, nightId, "b1");
      }
      if (name === "publish") {
        throw new Error("killed");
      }
      return undefined;
    });
    await expect(runBug(deps(first.steps), BUG)).rejects.toThrow("killed");
    expect(getBug(ledger, nightId, "b1")?.state).toBe("fixed");

    // As if the process died after `fix` recorded its state but before its checkpoint was saved.
    saveCheckpoint(ledger, nightId, "b1", afterLocate);
    const second = recordingSteps();
    expect(await resumeBug(deps(second.steps), BUG)).toBe("pr_open");
    expect(second.calls).toEqual(["b1:fix", "b1:challenge", "b1:publish"]);
    expect(states()).toEqual(["triaged", "reproduced", "verified", "located", "fixed", "pr_open"]);
    expect(lines).toContain("[b1] resuming after triage, reproduce, verify, locate");
  });
});
