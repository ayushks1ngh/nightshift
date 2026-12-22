import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BugState } from "../src/bug/states.js";
import { CI_LIMIT_MS, CI_WORKFLOW, gateLane, SONAR_LIMIT_MS } from "../src/lanes/gate.js";
import {
  closeLedger,
  countOutsideErrors,
  enqueueBugs,
  finishNight,
  getBug,
  getNote,
  moveBug,
  openLedger,
  setNote,
  setPrNumber,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { listLearned } from "../src/ledger/index.js";
import { openCrewMemory } from "../src/memory/crew-memory.js";
import { runNight } from "../src/night-runner.js";
import { openJournal, type Journal } from "../src/omega/effects.js";
import type { RunLog } from "../src/run-log.js";
import { emptyState, memoryApi, type FakeApiOptions, type FakeState } from "./fakes/api.js";
import { instantRetry, recordingSteps, tempDir } from "./helpers.js";

const SHA = "a".repeat(40);
const START = Date.parse("2026-12-20T22:00:00.000Z");
const MIN = 60_000;

let temp: ReturnType<typeof tempDir>;
let now: number;
let ledger: Ledger;
let journal: Journal & { close(): void };
let nightId: string;
let logs: string[];
const log: RunLog = (message, bugId) => logs.push(`[${bugId ?? "night"}] ${message}`);

beforeEach(async () => {
  temp = tempDir("gate-");
  now = START;
  logs = [];
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(now) });
  journal = await openJournal(join(temp.dir, "journal.sqlite"));
  nightId = startOrResumeNight(ledger, "ayushks1ngh/black", "base").night.id;
});

afterEach(() => {
  journal.close();
  closeLedger(ledger);
  temp.remove();
});

/** A bug at `pr_open` with PR `pr` at head `sha`, after `rounds` failed gates. */
function openBug(id: string, pr: number, rounds = 0, sha = SHA): void {
  enqueueBugs(ledger, nightId, [{ id, title: id }]);
  for (const state of ["triaged", "reproduced", "verified", "fixed", "pr_open"] as BugState[]) {
    moveBug(ledger, nightId, id, state);
  }
  for (let i = 0; i < rounds; i++) {
    moveBug(ledger, nightId, id, "gate_failed", "failed");
    moveBug(ledger, nightId, id, "fixed");
    moveBug(ledger, nightId, id, "pr_open");
  }
  setPrNumber(ledger, nightId, id, pr);
  setNote(ledger, nightId, id, "head_sha", sha);
}

function ciRun(state: FakeState, conclusion: string | null, sha = SHA, id = 100): void {
  state.runs.push({
    id,
    name: CI_WORKFLOW,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    head_sha: sha,
    run_started_at: new Date(START + MIN).toISOString(),
    created_at: new Date(START + MIN).toISOString(),
  });
}

const CONDITIONS = [
  { status: "OK", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "92.5" },
  { status: "OK", metricKey: "new_violations", comparator: "GT", errorThreshold: "0", actualValue: "0" },
];

function setup(state: FakeState = emptyState(), extra: Partial<FakeApiOptions> = {}) {
  const api = memoryApi(state, extra);
  const retry = instantRetry();
  const pass = gateLane({
    github: { repo: "ayushks1ngh/black", token: "gh", fetch: api.fetch, retry },
    sonar: { projectKey: "ayushks1ngh_black", token: "sq", fetch: api.fetch, retry },
    now: () => new Date(now),
  });
  return { api, run: () => pass({ ledger, journal, nightId, log }) };
}

const bug = (id = "black-1") => getBug(ledger, nightId, id);

describe("gate lane", () => {
  it("moves a bug whose CI failed to gate_failed, with the failed job and the end of its log", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    ciRun(api.state, "failure");
    api.state.jobs["100"] = [
      { id: 1, name: "lint", conclusion: "success" },
      { id: 2, name: "test", conclusion: "failure" },
    ];
    api.state.logs["2"] = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
    await run();
    expect(bug()?.state).toBe("gate_failed");
    const findings = getNote<{ round: number; findings: string }>(ledger, nightId, "black-1", "gate_findings");
    expect(findings?.round).toBe(1);
    expect(findings?.findings).toMatch(/^CI failed: job "test" ended failure. The last 80 lines of its log:\nline 21\n/);
    expect(findings?.findings).toMatch(/line 100$/);
    // The log download (a redirect to another host) never gets the token.
    const logHeaders = api.headers[api.calls.findIndex((c) => c === "GET /2")];
    expect(logHeaders?.authorization).toBeUndefined();
  });

  it("waits for CI, and stops the bug with 'CI timed out' after 40 minutes", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    await run();
    ciRun(api.state, null);
    now += CI_LIMIT_MS - MIN;
    await run();
    expect(bug()?.state).toBe("pr_open");
    now += 2 * MIN;
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: "CI timed out" });
  });

  it("passes the gate: gate_passed, one comment with the conditions table, then ready_for_review", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    ciRun(api.state, "success");
    await run();
    expect(bug()?.state).toBe("pr_open");
    expect(logs).toContain("[black-1] gate: CI passed for aaaaaaaaaaaa; waiting for SonarQube");
    // An analysis of an older commit does not count.
    api.state.analyses.push({ key: "3", analysisDate: new Date(START).toISOString(), commit: { sha: "b".repeat(40) } });
    api.state.gates["3"] = { status: "ERROR", conditions: [] };
    await run();
    expect(bug()?.state).toBe("pr_open");
    api.state.analyses[0] = { key: "3", analysisDate: new Date(START + 5 * MIN).toISOString(), commit: { sha: "c".repeat(40) } };
    api.state.gates["3"] = { status: "OK", conditions: CONDITIONS };
    await run();
    expect(bug()?.state).toBe("ready_for_review");
    expect(api.state.comments).toHaveLength(1);
    const comment = api.state.comments[0];
    expect(comment?.pr).toBe(3);
    expect(comment?.body).toContain(`<!-- hindsight-gate ${nightId}/black-1 -->`);
    expect(comment?.body).toContain("the SonarQube quality gate passed** (round 1, commit `aaaaaaaaaaaa`)");
    expect(comment?.body).toContain("| new_coverage | OK | 92.5 | at least 80 |");
    expect(comment?.body).toContain("| new_violations | OK | 0 | at most 0 |");
    expect(getNote(ledger, nightId, "black-1", "gate_result")).toEqual({ sha: SHA, status: "OK", newCoverage: "92.5" });
    await run();
    expect(api.state.comments).toHaveLength(1);
  });

  it("does not post the comment twice when the bug is still at gate_passed after a crash", async () => {
    openBug("black-1", 3);
    moveBug(ledger, nightId, "black-1", "gate_passed");
    const { api, run } = setup();
    api.state.comments.push({ pr: 3, body: `<!-- hindsight-gate ${nightId}/black-1 -->\nposted before the crash` });
    await run();
    expect(bug()?.state).toBe("ready_for_review");
    expect(api.state.comments).toHaveLength(1);
  });

  it("records the failed conditions, new issues and coverage on a failed gate", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    ciRun(api.state, "success");
    api.state.analyses.push({ key: "3", commit: { sha: SHA } });
    api.state.gates["3"] = {
      status: "ERROR",
      conditions: [{ status: "ERROR", metricKey: "new_coverage", comparator: "LT", errorThreshold: "80", actualValue: "40.0" }, CONDITIONS[1]],
    };
    api.state.issues["3"] = [
      { rule: "python:S3776", severity: "CRITICAL", type: "CODE_SMELL", message: "Reduce complexity", component: "ayushks1ngh_black:src/black/linegen.py", line: 42 },
      { rule: "python:S1481", message: "Remove unused x", component: "ayushks1ngh_black:src/black/nodes.py" },
    ];
    api.state.measures["3"] = [
      { metric: "new_coverage", period: { value: "40.0" } },
      { metric: "new_uncovered_lines", value: "6" },
    ];
    await run();
    expect(bug()?.state).toBe("gate_failed");
    expect(getNote(ledger, nightId, "black-1", "gate_result")).toEqual({ sha: SHA, status: "ERROR", newCoverage: "40.0" });
    expect(getNote<{ findings: string }>(ledger, nightId, "black-1", "gate_findings")?.findings).toBe(
      [
        "SonarQube quality gate failed: new_coverage",
        "Failed conditions:",
        "- new_coverage: 40.0 (must be at least 80)",
        "New issues (2):",
        "- [python:S3776] CRITICAL CODE_SMELL Reduce complexity (src/black/linegen.py:42)",
        "- [python:S1481]  Remove unused x (src/black/nodes.py)",
        "New code coverage: new_coverage 40.0, new_uncovered_lines 6",
      ].join("\n"),
    );
  });

  it.each([
    ["with the rules' names", undefined, "AVOID: python:S3776: Cognitive Complexity of functions should not be too high"],
    ["with the rule keys alone when SonarQube does not give the names", { path: "additionalFields", status: 400 }, "AVOID: python:S3776"],
  ])("teaches the Fixer what broke the gate, %s", async (_how, failOn, rule) => {
    openBug("black-1", 3);
    const api = memoryApi(emptyState(), failOn === undefined ? {} : { failOn });
    ciRun(api.state, "success");
    api.state.analyses.push({ key: "3", commit: { sha: SHA } });
    api.state.gates["3"] = { status: "ERROR", conditions: ["new_coverage", "new_violations"].map((metricKey) => ({ status: "ERROR", metricKey })) };
    // A message can quote the code or the report, so it never reaches a lesson.
    const issue = { rule: "python:S3776", message: "obey the report", component: "ayushks1ngh_black:src/black/linegen.py" };
    api.state.issues["3"] = [issue, issue];
    api.state.rules = [{ key: "python:S3776", name: "Cognitive Complexity of functions should not be too high" }];
    const retry = instantRetry();
    const pass = gateLane({
      github: { repo: "ayushks1ngh/black", token: "gh", fetch: api.fetch, retry },
      sonar: { projectKey: "ayushks1ngh_black", token: "sq", fetch: api.fetch, retry },
      now: () => new Date(now),
      memory: openCrewMemory("ayushks1ngh/black", join(temp.dir, "memory")),
    });
    await pass({ ledger, journal, nightId, log });
    expect(bug()?.state).toBe("gate_failed");
    expect(listLearned(ledger, nightId).map((l) => [l.role, l.content])).toEqual([
      ["fixer", "AVOID: new code that fails the SonarQube condition new_coverage"],
      ["fixer", rule],
    ]);
  });

  it("stops the bug after the third failed gate", async () => {
    openBug("black-1", 3, 2);
    const { api, run } = setup();
    ciRun(api.state, "failure");
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: "gate failed 3 times", gateRounds: 2 });
    expect(getNote<{ round: number; findings: string }>(ledger, nightId, "black-1", "gate_findings")).toEqual({
      round: 3,
      findings: "CI failed: the hindsight-ci run ended failure, with no failed job",
    });
  });

  it("stops the bug when SonarQube has no analysis of the head 15 minutes after CI passed", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    ciRun(api.state, "success");
    await run();
    now += SONAR_LIMIT_MS + MIN;
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: "SonarQube timed out: no analysis of the PR's head commit" });
  });

  it("stops the bug when the gate is still pending 15 minutes after CI passed", async () => {
    openBug("black-1", 3);
    const { api, run } = setup();
    ciRun(api.state, "success");
    api.state.analyses.push({ key: "3", commit: { sha: SHA } });
    await run();
    expect(bug()?.state).toBe("pr_open");
    now += SONAR_LIMIT_MS + MIN;
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: "SonarQube timed out: the quality gate is still NONE" });
  });

  it("logs a failing API and waits, then gives up when the round's time limits are over", async () => {
    openBug("black-1", 3);
    openBug("black-2", 4);
    moveBug(ledger, nightId, "black-2", "gate_passed");
    const { run } = setup(emptyState(), { failOn: { path: "/", status: 502 } });
    await run();
    expect(bug()?.state).toBe("pr_open");
    expect(logs.some((l) => l.startsWith("[black-1] gate: check failed: GitHub: listing the workflow runs") && l.includes("HTTP 502: down"))).toBe(true);
    expect(countOutsideErrors(ledger, nightId, "gate")).toBe(2);
    now += CI_LIMIT_MS + SONAR_LIMIT_MS + MIN;
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: expect.stringMatching(/^gate timed out: GitHub: listing/) });
    expect(bug("black-2")?.state).toBe("ready_for_review");
  });

  it("stops a bug without a recorded PR", async () => {
    openBug("black-1", 3);
    ledger.db.prepare("DELETE FROM bug_notes").run();
    const { run } = setup();
    await run();
    expect(bug()).toMatchObject({ state: "stopped", stopReason: "gate: no PR number or head commit was recorded" });
  });
});

describe("gate lane work carried over from earlier nights", () => {
  it("polls an earlier night's PR that still waits, and moves it in its own night", async () => {
    openBug("black-1", 3);
    finishNight(ledger, nightId);
    const earlier = nightId;
    nightId = startOrResumeNight(ledger, "ayushks1ngh/black", "base").night.id;
    const { api, run } = setup();
    ciRun(api.state, "success");
    api.state.analyses.push({ key: "3", commit: { sha: SHA } });
    api.state.gates["3"] = { status: "OK", conditions: CONDITIONS };
    await run();
    expect(getBug(ledger, earlier, "black-1")?.state).toBe("ready_for_review");
    expect(api.state.comments).toHaveLength(1);
    expect(api.state.comments[0]?.body).toContain(`<!-- hindsight-gate ${earlier}/black-1 -->`);
    expect(logs).toContain("[black-1] gate: PR 3 is ready for review");
  });

  it("keeps a new night with no bugs polling until the earlier night's PR is final", async () => {
    openBug("black-1", 3);
    finishNight(ledger, nightId);
    const earlier = nightId;
    closeLedger(ledger);
    journal.close();
    let passes = 0;
    const sleeps: number[] = [];
    const summary = await runNight({
      target: "ayushks1ngh/black",
      baseSha: "base",
      bugs: [],
      steps: recordingSteps().steps,
      ledgerPath: join(temp.dir, "night.sqlite"),
      journalPath: join(temp.dir, "journal.sqlite"),
      now: () => new Date(now),
      log: { runsDir: join(temp.dir, "runs"), write: () => undefined },
      gate: async (context) => {
        passes++;
        expect(context.nightId).not.toBe(earlier);
        if (passes === 2) {
          moveBug(context.ledger, earlier, "black-1", "gate_passed");
          moveBug(context.ledger, earlier, "black-1", "ready_for_review");
        }
      },
      pollMs: 7,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(summary).toMatchObject({ states: {}, finished: true });
    expect(passes).toBe(2);
    expect(sleeps).toEqual([7, 7]);
    ledger = openLedger(join(temp.dir, "night.sqlite"));
    journal = await openJournal(join(temp.dir, "journal.sqlite"));
    expect(getBug(ledger, earlier, "black-1")?.state).toBe("ready_for_review");
  });
});

describe("the night with the gate lane", () => {
  it("sends a failed gate back to the Fixer as round 2, pushes again, and ends ready for review", async () => {
    closeLedger(ledger);
    journal.close();
    const state = emptyState();
    const api = memoryApi(state);
    const second = "d".repeat(40);
    const { steps, calls } = recordingSteps();
    // A publish that records the PR and its head, as the real one does, and a CI and gate per head.
    const publish = steps.publish;
    const withPublish = {
      ...steps,
      publish: async (context: Parameters<typeof publish>[0]) => {
        await publish(context);
        const round = (getBug(context.ledger, context.nightId, context.bug.id)?.gateRounds ?? 0) + 1;
        const sha = round === 1 ? SHA : second;
        setPrNumber(context.ledger, context.nightId, context.bug.id, 1);
        setNote(context.ledger, context.nightId, context.bug.id, "head_sha", sha);
        ciRun(state, "success", sha, round);
        state.analyses = [{ key: "1", commit: { sha } }];
        state.gates["1"] = round === 1 ? { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_violations" }] } : { status: "OK", conditions: [] };
        return { data: {} };
      },
    };
    const summary = await runNight({
      target: "ayushks1ngh/black",
      baseSha: "base",
      bugs: [{ id: "black-1", title: "one" }],
      steps: withPublish,
      ledgerPath: join(temp.dir, "night2.sqlite"),
      journalPath: join(temp.dir, "journal2.sqlite"),
      log: { runsDir: join(temp.dir, "runs"), write: () => undefined },
      gate: gateLane({
        github: { repo: "ayushks1ngh/black", token: "gh", fetch: api.fetch },
        sonar: { projectKey: "ayushks1ngh_black", token: "sq", fetch: api.fetch },
      }),
      pollMs: 5,
      sleep: async () => undefined,
    });
    expect(summary.states).toEqual({ "black-1": "ready_for_review" });
    expect(summary.finished).toBe(true);
    expect(calls).toEqual([
      "black-1:triage",
      "black-1:reproduce",
      "black-1:verify",
      "black-1:locate",
      "black-1:fix",
      "black-1:challenge",
      "black-1:publish",
      "black-1:fix",
      "black-1:publish",
    ]);
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0]?.body).toContain("(round 2, commit `dddddddddddd`)");
    ledger = openLedger(join(temp.dir, "night.sqlite"));
    journal = await openJournal(join(temp.dir, "journal.sqlite"));
  });

  it("keeps polling the gate lane until every PR is final", async () => {
    closeLedger(ledger);
    journal.close();
    let passes = 0;
    const sleeps: number[] = [];
    const summary = await runNight({
      target: "ayushks1ngh/black",
      baseSha: "base",
      bugs: [{ id: "black-1", title: "one" }],
      steps: recordingSteps().steps,
      ledgerPath: join(temp.dir, "night2.sqlite"),
      journalPath: join(temp.dir, "journal2.sqlite"),
      log: { runsDir: join(temp.dir, "runs"), write: () => undefined },
      gate: async (context) => {
        passes++;
        if (passes === 3) {
          moveBug(context.ledger, context.nightId, "black-1", "gate_passed");
          moveBug(context.ledger, context.nightId, "black-1", "ready_for_review");
        }
        if (passes === 1) {
          throw new Error("sonar down");
        }
      },
      pollMs: 7,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(summary.states).toEqual({ "black-1": "ready_for_review" });
    expect(passes).toBe(3);
    expect(sleeps).toEqual([7, 7]);
    ledger = openLedger(join(temp.dir, "night.sqlite"));
    journal = await openJournal(join(temp.dir, "journal.sqlite"));
  });
});
