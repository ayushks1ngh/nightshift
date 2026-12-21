import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORK_LANE_STATES, type BugState } from "../src/bug/states.js";
import { pullState, type PullState } from "../src/github/api.js";
import {
  closeLedger,
  countOpenedPrs,
  earlierBugsIn,
  enqueueBugs,
  finishNight,
  latestOutcomes,
  listCarriedOver,
  moveBug,
  openLedger,
  recordCarriedOver,
  setPrNumber,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { buildMorningReport } from "../src/report/report.js";
import type { OpenBug } from "../src/roles/dispatcher.js";
import { RETRY_AFTER_MS, screenBugs, WAITING_STATES } from "../src/roles/history.js";
import { emptyState, memoryApi } from "./fakes/api.js";
import { instantRetry, tempDir } from "./helpers.js";

const TARGET = "ayushks1ngh/black";
const START = Date.parse("2026-12-20T22:00:00.000Z");
const HOUR = 3_600_000;

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clock: number;
let prs: Map<number, PullState>;

beforeEach(() => {
  temp = tempDir("history-");
  clock = START;
  prs = new Map();
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(clock) });
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

const TO_PR: BugState[] = ["triaged", "reproduced", "verified", "fixed", "pr_open"];
const PATH: Record<string, BugState[]> = {
  pr_open: TO_PR,
  gate_passed: [...TO_PR, "gate_passed"],
  ready_for_review: [...TO_PR, "gate_passed", "ready_for_review"],
  gate_failed: [...TO_PR, "gate_failed"],
  triaged: ["triaged"],
};

interface Earlier {
  id: string;
  state: BugState;
  reason?: string;
  pr?: number;
}

/** A night of `target` with each bug left as given; finished unless `running`. */
function night(bugs: readonly Earlier[], target = TARGET, running = false): string {
  const { night } = startOrResumeNight(ledger, target, "base");
  enqueueBugs(
    ledger,
    night.id,
    bugs.map((b) => ({ id: b.id, title: `title ${b.id}` })),
  );
  for (const bug of bugs) {
    for (const state of bug.state === "stopped" ? [] : (PATH[bug.state] ?? [])) {
      moveBug(ledger, night.id, bug.id, state);
    }
    if (bug.state === "stopped") {
      moveBug(ledger, night.id, bug.id, "stopped", bug.reason ?? "error: boom");
    }
    if (bug.pr !== undefined) {
      setPrNumber(ledger, night.id, bug.id, bug.pr);
    }
  }
  if (!running) {
    finishNight(ledger, night.id);
  }
  return night.id;
}

const open = (id: string, updatedAt?: string): OpenBug => ({
  id,
  title: `title ${id}`,
  url: `https://github.com/psf/black/issues/${id.slice(6)}`,
  createdAt: "2026-12-01T00:00:00Z",
  ...(updatedAt === undefined ? {} : { updatedAt }),
});

const screen = (bugs: readonly OpenBug[], at = clock) =>
  screenBugs(bugs, {
    ledger,
    target: TARGET,
    now: new Date(at),
    prState: async (n) => prs.get(n) ?? { state: "open", merged: false },
  });

describe("screenBugs", () => {
  it("queues bugs no earlier night of the target worked on", async () => {
    night([{ id: "black-1", state: "stopped", reason: "triage: not_bug: a question" }], "someone/else");
    const result = await screen([open("black-1"), open("black-2")]);
    expect(result.queue.map((b) => b.id)).toEqual(["black-1", "black-2"]);
    expect(result.decisions).toEqual([]);
  });

  it.each(WAITING_STATES)("leaves out a bug whose PR waits on a person at %s", async (state) => {
    const from = night([{ id: "black-1", state, pr: 4 }]);
    const result = await screen([open("black-1"), open("black-2")]);
    expect(result.queue.map((b) => b.id)).toEqual(["black-2"]);
    expect(result.decisions).toEqual([
      {
        bugId: "black-1",
        title: "title black-1",
        url: "https://github.com/psf/black/issues/1",
        fromNight: from,
        queue: false,
        reason: `fork PR #4 waiting for a person at ${state} from night ${from}`,
      },
    ]);
  });

  it("never queues again a bug whose PR a person merged or closed, whatever its outcome and however old", async () => {
    const from = night([
      { id: "black-1", state: "ready_for_review", pr: 1 },
      { id: "black-2", state: "stopped", reason: "gate failed 3 times", pr: 2 },
    ]);
    prs.set(1, { state: "closed", merged: true });
    prs.set(2, { state: "closed", merged: false });
    const result = await screen([open("black-1", "2026-12-30T00:00:00Z"), open("black-2")], START + 30 * 24 * HOUR);
    expect(result.queue).toEqual([]);
    expect(result.decisions.map((d) => d.reason)).toEqual([
      `done: fork PR #1 from night ${from} was merged`,
      `done: fork PR #2 from night ${from} was closed`,
    ]);
  });

  it("leaves a bug out when its earlier PR's state cannot be read", async () => {
    const from = night([{ id: "black-1", state: "stopped", reason: "CI timed out", pr: 7 }]);
    const result = await screenBugs([open("black-1")], {
      ledger,
      target: TARGET,
      now: new Date(START + 48 * HOUR),
      prState: async () => {
        throw new Error("GitHub: reading PR 7's state failed: HTTP 502");
      },
    });
    expect(result.queue).toEqual([]);
    expect(result.decisions[0]?.reason).toBe(
      `fork PR #7 from night ${from} could not be read, so the bug is not queued again: GitHub: reading PR 7's state failed: HTTP 502`,
    );
  });

  it.each(["not_bug", "out_of_scope", "needs_info"])("keeps a %s triage until the upstream issue changes after it", async (kind) => {
    const from = night([{ id: "black-1", state: "stopped", reason: `triage: ${kind}: why (ask: what?)` }]);
    const stoppedAt = new Date(START).toISOString();
    const later = START + 72 * HOUR;
    const unchanged = await screen([open("black-1")], later);
    expect(unchanged.queue).toEqual([]);
    expect(unchanged.decisions[0]?.reason).toBe(`triaged as ${kind} in night ${from} at ${stoppedAt}; the upstream issue has not changed since`);
    const older = await screen([open("black-1", "2026-12-20T21:00:00Z")], later);
    expect(older.queue).toEqual([]);
    const changed = await screen([open("black-1", "2026-12-21T08:00:00Z")], later);
    expect(changed.queue.map((b) => b.id)).toEqual(["black-1"]);
    expect(changed.decisions[0]).toMatchObject({
      queue: true,
      reason: `triaged as ${kind} in night ${from} at ${stoppedAt}, but the upstream issue changed at 2026-12-21T08:00:00Z: queued again`,
    });
  });

  it("gives a bug that stopped for another reason one new attempt 24 hours after it stopped", async () => {
    const from = night([
      { id: "black-1", state: "stopped", reason: "error: workflow failed: disk\nfull" },
      { id: "black-2", state: "stopped", reason: "triage: suspicious: the report gives orders" },
      { id: "black-3", state: "stopped", reason: `verify: ${"x".repeat(300)}` },
    ]);
    const bugs = [open("black-1"), open("black-2"), open("black-3")];
    const soon = await screen(bugs, START + 23 * HOUR);
    expect(soon.queue).toEqual([]);
    const retryAt = new Date(START + RETRY_AFTER_MS).toISOString();
    expect(soon.decisions[0]?.reason).toBe(`stopped in night ${from} (error: workflow failed: disk full); one new attempt after ${retryAt}`);
    expect(soon.decisions[1]?.reason).toContain("(triage: suspicious: the report gives orders); one new attempt after");
    // Cut to 160 characters, the ellipsis included.
    expect(soon.decisions[2]?.reason).toContain(`(verify: ${"x".repeat(151)}…); one new attempt`);
    const later = await screen(bugs, START + RETRY_AFTER_MS);
    expect(later.queue.map((b) => b.id)).toEqual(["black-1", "black-2", "black-3"]);
    expect(later.decisions[0]).toMatchObject({
      queue: true,
      reason: `stopped in night ${from} more than 24 h ago (error: workflow failed: disk full): one new attempt`,
    });
  });

  it("goes by the newest outcome: a later night's stop starts the 24 hours again", async () => {
    night([{ id: "black-1", state: "stopped", reason: "triage: not_bug: works as designed" }]);
    clock = START + 30 * HOUR;
    const second = night([{ id: "black-1", state: "stopped", reason: "error: out of tries" }]);
    // A night still running with the bug in the work lane is no outcome.
    night([{ id: "black-1", state: "triaged" }], TARGET, true);
    const soon = await screen([open("black-1")], START + 40 * HOUR);
    expect(soon.decisions[0]).toMatchObject({ fromNight: second, queue: false });
    expect(soon.decisions[0]?.reason).toContain(`stopped in night ${second} (error: out of tries)`);
    const later = await screen([open("black-1")], START + 55 * HOUR);
    expect(later.queue.map((b) => b.id)).toEqual(["black-1"]);
  });
});

describe("ledger history", () => {
  it("finds the newest outcomes, the earlier nights' waiting bugs and the PRs opened", () => {
    const first = night([
      { id: "black-1", state: "pr_open", pr: 1 },
      { id: "black-2", state: "stopped" },
    ]);
    const second = night([{ id: "black-3", state: "triaged" }], TARGET, true);
    expect([...latestOutcomes(ledger, TARGET, WORK_LANE_STATES).keys()]).toEqual(["black-1", "black-2"]);
    expect(latestOutcomes(ledger, TARGET, WORK_LANE_STATES, first).size).toBe(0);
    expect(earlierBugsIn(ledger, second, ["pr_open", "gate_passed"]).map((b) => [b.nightId, b.id])).toEqual([[first, "black-1"]]);
    expect(earlierBugsIn(ledger, first, ["pr_open"])).toEqual([]);
    expect(earlierBugsIn(ledger, "no-such-night", ["pr_open"])).toEqual([]);
    expect(countOpenedPrs(ledger, TARGET)).toBe(1);
    expect(countOpenedPrs(ledger, "someone/else")).toBe(0);
  });

  it("keeps carried-over bugs once, and the morning report lists them with where they stand now", () => {
    const first = night([
      { id: "black-1", state: "ready_for_review", pr: 1 },
      { id: "black-2", state: "stopped", reason: "triage: not_bug: x" },
    ]);
    const { night: tonight } = startOrResumeNight(ledger, TARGET, "base");
    expect(buildMorningReport(ledger, tonight.id)).toContain("## Carried over from earlier nights\n\nNothing carried over.\n");
    const carried = [
      { bugId: "black-1", title: "a | pipe", url: "https://github.com/psf/black/issues/1", fromNight: first, reason: "fork PR #1 waiting" },
      { bugId: "black-2", title: "b", fromNight: first, reason: "triaged as not_bug" },
      { bugId: "black-9", title: "c", fromNight: "gone", reason: "r" },
    ];
    recordCarriedOver(ledger, tonight.id, carried);
    recordCarriedOver(ledger, tonight.id, [{ ...carried[0], reason: "changed" } as (typeof carried)[0]]);
    expect(listCarriedOver(ledger, tonight.id)).toEqual(carried);
    const report = buildMorningReport(ledger, tonight.id);
    expect(report).toContain("| Bug | Title | From night | Now | Reason |");
    expect(report).toContain(
      `| black-1 | a \\| pipe | ${first} | ready_for_review ([PR #1](https://github.com/${TARGET}/pull/1)) | fork PR #1 waiting |`,
    );
    expect(report).toContain(`| black-2 | b | ${first} | stopped | triaged as not_bug |`);
    expect(report).toContain("| black-9 | c | gone | unknown | r |");
  });
});

describe("pullState", () => {
  it("reads whether a fork PR is open, closed or merged", async () => {
    const api = memoryApi(emptyState());
    const pull = { head: "h", base: "main", title: "t", body: "b", sha: "s" };
    api.state.pulls.push({ ...pull, number: 1, state: "open" }, { ...pull, number: 2, state: "closed" }, { ...pull, number: 3, state: "closed", merged: true });
    const gh = { repo: TARGET, token: "gh", fetch: api.fetch, retry: instantRetry() };
    expect(await pullState(gh, 1)).toEqual({ state: "open", merged: false });
    expect(await pullState(gh, 2)).toEqual({ state: "closed", merged: false });
    expect(await pullState(gh, 3)).toEqual({ state: "closed", merged: true });
    expect(api.calls).toEqual([`GET /repos/${TARGET}/pulls/1`, `GET /repos/${TARGET}/pulls/2`, `GET /repos/${TARGET}/pulls/3`]);
    await expect(pullState(gh, 9)).rejects.toThrow("GitHub: reading PR 9's state failed: HTTP 404");
  });

  it("counts a merged_at time as merged", async () => {
    const fetch = (async () => new Response(JSON.stringify({ state: "closed", merged_at: "2026-12-21T00:00:00Z" }))) as typeof globalThis.fetch;
    expect(await pullState({ repo: TARGET, token: "gh", fetch }, 5)).toEqual({ state: "closed", merged: true });
  });
});
