import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeLedger,
  currentNight,
  enqueueBugs,
  finishNight,
  getBug,
  getNight,
  listBugs,
  listEvents,
  loadCheckpoint,
  moveBug,
  nightIdFor,
  openLedger,
  saveCheckpoint,
  startOrResumeNight,
  unfinishedBugs,
  type Ledger,
} from "../src/ledger/index.js";
import { inTransaction } from "../src/ledger/db.js";
import { DatabaseSync } from "node:sqlite";
import { bugCostMicros, freezeTest, listTirionRuns, outsideErrorCounts, recordOutsideError, recordTirionRun, type OutsideErrorKind } from "../src/ledger/index.js";
import { widenOutsideErrorKinds } from "../src/ledger/outside-errors-migration.js";

let dir: string;
let ledger: Ledger;
let clock: Date;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ledger-"));
  clock = new Date("2026-12-20T21:30:00.000Z");
  ledger = openLedger(join(dir, "nested", "night.sqlite"), { now: () => clock });
});

afterEach(() => {
  closeLedger(ledger);
  rmSync(dir, { recursive: true, force: true });
});

const TARGET = "octocat/hello-world";

function night(): string {
  const { night } = startOrResumeNight(ledger, TARGET, "abc123");
  enqueueBugs(ledger, night.id, [
    { id: "1", title: "one" },
    { id: "2", title: "two" },
  ]);
  return night.id;
}

describe("nights", () => {
  it("names a night by date and target", () => {
    expect(nightIdFor(TARGET, "2026-12-20T21:30:00.000Z")).toBe("2026-12-20-octocat-hello-world");
  });

  it("starts a new night, then resumes it without changing the base commit", () => {
    const first = startOrResumeNight(ledger, TARGET, "abc123");
    expect(first).toEqual({
      resumed: false,
      night: {
        id: "2026-12-20-octocat-hello-world",
        target: TARGET,
        baseSha: "abc123",
        startedAt: "2026-12-20T21:30:00.000Z",
        status: "running",
      },
    });
    clock = new Date("2026-12-21T03:00:00.000Z");
    const second = startOrResumeNight(ledger, TARGET, "def456");
    expect(second).toEqual({ resumed: true, night: first.night });
    expect(currentNight(ledger, TARGET)).toEqual(first.night);
  });

  it("keeps nights of different targets apart", () => {
    const a = startOrResumeNight(ledger, TARGET, "abc");
    const b = startOrResumeNight(ledger, "other/repo", "def");
    expect(b.resumed).toBe(false);
    expect(b.night.id).not.toBe(a.night.id);
  });

  it("starts a new night after the last one finished, with a free id", () => {
    const first = startOrResumeNight(ledger, TARGET, "abc");
    finishNight(ledger, first.night.id);
    expect(getNight(ledger, first.night.id)?.status).toBe("finished");
    expect(currentNight(ledger, TARGET)).toBeUndefined();
    const second = startOrResumeNight(ledger, TARGET, "def");
    expect(second.resumed).toBe(false);
    expect(second.night.id).toBe("2026-12-20-octocat-hello-world-2");
    expect(second.night.baseSha).toBe("def");
  });

  it("survives closing and reopening the file", () => {
    const id = night();
    closeLedger(ledger);
    closeLedger(ledger);
    ledger = openLedger(join(dir, "nested", "night.sqlite"));
    expect(startOrResumeNight(ledger, TARGET, "zzz").night.baseSha).toBe("abc123");
    expect(listBugs(ledger, id).map((b) => b.id)).toEqual(["1", "2"]);
  });
});

describe("enqueueBugs", () => {
  it("queues bugs in order and is idempotent", () => {
    const id = night();
    expect(enqueueBugs(ledger, id, [{ id: "2", title: "two again" }, { id: "3", title: "three" }])).toBe(1);
    const bugs = listBugs(ledger, id);
    expect(bugs.map((b) => [b.id, b.title, b.state])).toEqual([
      ["1", "one", "queued"],
      ["2", "two", "queued"],
      ["3", "three", "queued"],
    ]);
    expect(bugs[0]).toEqual({
      nightId: id,
      id: "1",
      title: "one",
      state: "queued",
      gateRounds: 0,
      updatedAt: "2026-12-20T21:30:00.000Z",
    });
  });
});

describe("moveBug", () => {
  it("moves a bug and appends the event", () => {
    const id = night();
    clock = new Date("2026-12-20T22:00:00.000Z");
    const bug = moveBug(ledger, id, "1", "triaged");
    expect(bug.state).toBe("triaged");
    expect(bug.updatedAt).toBe("2026-12-20T22:00:00.000Z");
    expect(listEvents(ledger, id)).toEqual([
      { id: 1, nightId: id, bugId: "1", from: "queued", to: "triaged", at: "2026-12-20T22:00:00.000Z" },
    ]);
  });

  it("refuses a move canMove forbids, and changes nothing", () => {
    const id = night();
    expect(() => moveBug(ledger, id, "1", "fixed")).toThrow(
      "bug 1 cannot move from queued to fixed: fixed does not follow queued",
    );
    expect(getBug(ledger, id, "1")?.state).toBe("queued");
    expect(listEvents(ledger, id)).toEqual([]);
  });

  it("refuses to stop without a reason", () => {
    const id = night();
    expect(() => moveBug(ledger, id, "1", "stopped")).toThrow("stopping needs a reason");
  });

  it("refuses an unknown bug", () => {
    const id = night();
    expect(() => moveBug(ledger, id, "nope", "triaged")).toThrow(`bug nope is not in night ${id}`);
  });

  it("records the stop reason", () => {
    const id = night();
    const bug = moveBug(ledger, id, "2", "stopped", "not reproducible");
    expect(bug.stopReason).toBe("not reproducible");
    expect(listEvents(ledger, id)[0]?.reason).toBe("not reproducible");
    expect(unfinishedBugs(ledger, id).map((b) => b.id)).toEqual(["1"]);
  });

  it("counts gate rounds and refuses a fourth", () => {
    const id = night();
    for (const to of ["triaged", "reproduced", "verified", "fixed", "pr_open"] as const) {
      moveBug(ledger, id, "1", to);
    }
    for (let round = 1; round <= 3; round++) {
      moveBug(ledger, id, "1", "gate_failed");
      expect(moveBug(ledger, id, "1", "fixed").gateRounds).toBe(round);
      moveBug(ledger, id, "1", "pr_open");
    }
    moveBug(ledger, id, "1", "gate_failed");
    expect(() => moveBug(ledger, id, "1", "fixed")).toThrow("the gate already failed 3 times");
    moveBug(ledger, id, "1", "stopped", "gate failed 3 times");
    expect(() => moveBug(ledger, id, "1", "stopped", "again")).toThrow("stopped is final");
  });

  it("keeps events append-only", () => {
    const id = night();
    moveBug(ledger, id, "1", "triaged");
    expect(() => ledger.db.exec("UPDATE events SET to_state = 'fixed'")).toThrow("events are append-only");
    expect(() => ledger.db.exec("DELETE FROM events")).toThrow("events are append-only");
    expect(listEvents(ledger, id)).toHaveLength(1);
  });
});

describe("inTransaction", () => {
  it("rolls back everything when the work throws", () => {
    const id = night();
    expect(() =>
      inTransaction(ledger, () => {
        ledger.db.prepare("UPDATE bugs SET state = 'fixed' WHERE night_id = ?").run(id);
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(listBugs(ledger, id).map((b) => b.state)).toEqual(["queued", "queued"]);
  });
});

describe("bug report fields and the frozen test", () => {
  it("stores the report body and url", () => {
    const { night: n } = startOrResumeNight(ledger, TARGET, "abc");
    enqueueBugs(ledger, n.id, [{ id: "b", title: "t", body: "text", url: "https://x/1" }]);
    expect(getBug(ledger, n.id, "b")).toMatchObject({ body: "text", url: "https://x/1" });
    expect(getBug(ledger, n.id, "b")?.testPath).toBeUndefined();
  });

  it("freezes a test once, and refuses a different one later", () => {
    const id = night();
    freezeTest(ledger, id, "1", "tests/hindsight/test_1.py", "aa");
    freezeTest(ledger, id, "1", "tests/hindsight/test_1.py", "aa");
    expect(getBug(ledger, id, "1")).toMatchObject({ testPath: "tests/hindsight/test_1.py", frozenTestSha: "aa" });
    expect(() => freezeTest(ledger, id, "1", "tests/hindsight/test_1.py", "bb")).toThrow("already has a frozen test");
    expect(() => freezeTest(ledger, id, "nope", "p", "aa")).toThrow(`bug nope is not in night ${id}`);
  });

  it("adds the new columns to a ledger made before they existed", () => {
    const path = join(dir, "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE nights (id TEXT PRIMARY KEY, target TEXT NOT NULL, base_sha TEXT NOT NULL, started_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'finished')));
      CREATE TABLE bugs (night_id TEXT NOT NULL REFERENCES nights (id), bug_id TEXT NOT NULL, title TEXT NOT NULL,
      position INTEGER NOT NULL, state TEXT NOT NULL, stop_reason TEXT, gate_rounds INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL, PRIMARY KEY (night_id, bug_id));
      INSERT INTO nights VALUES ('n1', 'a/b', 'abc', '2026-12-20T00:00:00.000Z', 'running');
      INSERT INTO bugs (night_id, bug_id, title, position, state, updated_at) VALUES ('n1', 'b1', 'old', 1, 'queued', 'x');`);
    old.close();
    const reopened = openLedger(path);
    try {
      expect(getBug(reopened, "n1", "b1")).toMatchObject({ title: "old", state: "queued" });
      freezeTest(reopened, "n1", "b1", "p", "sha");
      expect(getBug(reopened, "n1", "b1")?.frozenTestSha).toBe("sha");
    } finally {
      closeLedger(reopened);
    }
  });
});

describe("tirion runs", () => {
  const run = { step: "reproduce", sessionId: "s-1", exitCode: 0, exitClassification: "success", permissionDecisions: 3 };

  it("records each launch and sums the cost per bug", () => {
    const id = night();
    recordTirionRun(ledger, id, { ...run, bugId: "1", costUsdMicros: 100.4 });
    recordTirionRun(ledger, id, { ...run, bugId: "1", costUsdMicros: 200 });
    recordTirionRun(ledger, id, { ...run, bugId: "2", costUsdMicros: 5 });
    expect(listTirionRuns(ledger, id)).toHaveLength(3);
    expect(listTirionRuns(ledger, id, "1")[0]).toEqual({
      id: 1,
      nightId: id,
      bugId: "1",
      ...run,
      costUsdMicros: 100,
      costBasis: "turn",
      at: "2026-12-20T21:30:00.000Z",
    });
    expect(bugCostMicros(ledger, id, "1")).toBe(300);
    expect(bugCostMicros(ledger, id, "3")).toBe(0);
  });

  it("keeps them append-only", () => {
    const id = night();
    recordTirionRun(ledger, id, { ...run, bugId: "1", costUsdMicros: 1 });
    expect(() => ledger.db.exec("UPDATE tirion_runs SET cost_usd_micros = 0")).toThrow("tirion runs are append-only");
    expect(() => ledger.db.exec("DELETE FROM tirion_runs")).toThrow("tirion runs are append-only");
  });

  // Backtest bug bt-black-3925: reproduce, three verifier retries and a fix round, all one resumed
  // session. These are the session's running totals Tirion reported after each run.
  const TOTALS = [849_967, 1_159_979, 1_647_308, 2_401_549, 3_259_888];
  const OWN = [849_967, 310_012, 487_329, 754_241, 858_339];
  const STEPS = ["reproduce", "verify", "verify", "verify", "fix-1"];
  const SESSION = "hs-2026-12-20-backtest-ayushks1ngh-black-bt-black-3925";
  const tick = () => (clock = new Date(clock.getTime() + 60_000));
  const costs = (id: string) => listTirionRuns(ledger, id).map((r) => [r.costUsdMicros, r.costBasis]);

  it("records each run's own turn cost, so a resumed session's runs sum to its total", () => {
    const id = night();
    TOTALS.forEach((total, i) => {
      tick();
      const cost = recordTirionRun(ledger, id, { ...run, bugId: "1", step: STEPS[i] as string, sessionId: SESSION, costUsdMicros: OWN[i] as number, sessionCostUsdMicros: total });
      expect(cost).toEqual({ costUsdMicros: OWN[i], costBasis: "turn" });
    });
    expect(costs(id)).toEqual(OWN.map((micros) => [micros, "turn"]));
    expect(listTirionRuns(ledger, id).map((r) => r.sessionCostUsdMicros)).toEqual(TOTALS);
    expect(bugCostMicros(ledger, id, "1")).toBe(3_259_888);
  });

  it("without a turn cost, takes the session total less the session's previous total, never below 0", () => {
    const id = night();
    const record = (bugId: string, sessionId: string, cost: { costUsdMicros?: number; sessionCostUsdMicros?: number }) => {
      tick();
      return recordTirionRun(ledger, id, { ...run, bugId, sessionId, ...cost });
    };
    TOTALS.forEach((total) => record("1", SESSION, { sessionCostUsdMicros: total }));
    expect(costs(id)).toEqual(OWN.map((micros, i) => [micros, i === 0 ? "session_total" : "session_diff"]));
    expect(bugCostMicros(ledger, id, "1")).toBe(3_259_888);
    // Another session starts from its own total; a run with no cost at all records 0 and is skipped
    // when the next run looks for the previous total; a falling total counts as 0.
    expect(record("2", "s-2", { sessionCostUsdMicros: 500 })).toEqual({ costUsdMicros: 500, costBasis: "session_total" });
    expect(record("2", "s-2", {})).toEqual({ costUsdMicros: 0, costBasis: "none" });
    expect(record("2", "s-2", { sessionCostUsdMicros: 650.4 })).toEqual({ costUsdMicros: 150, costBasis: "session_diff" });
    expect(record("2", "s-2", { sessionCostUsdMicros: 600 })).toEqual({ costUsdMicros: 0, costBasis: "session_diff" });
    expect(record("2", "s-2", { costUsdMicros: 70, sessionCostUsdMicros: 670 })).toEqual({ costUsdMicros: 70, costBasis: "turn" });
    expect(record("2", "s-2", { sessionCostUsdMicros: 700 })).toEqual({ costUsdMicros: 30, costBasis: "session_diff" });
  });

  it("rebuilds an older ledger's outside errors once to allow the baseline kind, keeping every row and append-only", () => {
    const path = join(dir, "before-d54.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE nights (id TEXT PRIMARY KEY, target TEXT NOT NULL, base_sha TEXT NOT NULL, started_at TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'finished')));
      INSERT INTO nights VALUES ('n', 'ayushks1ngh/black', 'abc', '2026-12-21T21:00:00.000Z', 'finished');
      CREATE TABLE outside_errors (id INTEGER PRIMARY KEY AUTOINCREMENT, night_id TEXT NOT NULL REFERENCES nights (id), bug_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('retried', 'deferred', 'stopped', 'mining', 'gate')), message TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TRIGGER outside_errors_no_update BEFORE UPDATE ON outside_errors
      BEGIN SELECT RAISE(ABORT, 'outside errors are append-only'); END;
      CREATE TRIGGER outside_errors_no_delete BEFORE DELETE ON outside_errors
      BEGIN SELECT RAISE(ABORT, 'outside errors are append-only'); END;
      INSERT INTO outside_errors VALUES (3, 'n', '1', 'retried', 'fetch failed', '2026-12-21T21:01:00.000Z');
      INSERT INTO outside_errors VALUES (7, 'n', NULL, 'mining', 'GitHub: 502', '2026-12-21T21:02:00.000Z');`);
    expect(() => old.exec("INSERT INTO outside_errors (night_id, kind, message, at) VALUES ('n', 'baseline', 'm', 't')")).toThrow(/CHECK constraint failed/);
    old.close();
    const rows = (l: Ledger) => l.db.prepare("SELECT * FROM outside_errors ORDER BY id").all();
    const kept = [
      { id: 3, night_id: "n", bug_id: "1", kind: "retried", message: "fetch failed", at: "2026-12-21T21:01:00.000Z" },
      { id: 7, night_id: "n", bug_id: null, kind: "mining", message: "GitHub: 502", at: "2026-12-21T21:02:00.000Z" },
    ];
    const first = openLedger(path, { now: () => clock });
    try {
      expect(rows(first)).toEqual(kept);
      recordOutsideError(first, "n", "baseline", "the full suite could not run at the base abc: pytest exited 4", "bt-black-1");
      expect(outsideErrorCounts(first, "n")).toEqual({ retried: 1, deferred: 0, stopped: 0, mining: 1, gate: 0, baseline: 1 });
      expect(() => first.db.exec("UPDATE outside_errors SET message = 'x'")).toThrow("outside errors are append-only");
      expect(() => first.db.exec("DELETE FROM outside_errors")).toThrow("outside errors are append-only");
      expect(() => recordOutsideError(first, "n", "nope" as OutsideErrorKind, "m")).toThrow(/CHECK constraint failed/);
    } finally {
      closeLedger(first);
    }
    // A second open changes nothing; new rows go on after the old ids.
    const again = new DatabaseSync(path);
    try {
      expect(widenOutsideErrorKinds(again)).toBe(false);
      expect((again.prepare("SELECT id FROM outside_errors ORDER BY id").all() as { id: number }[]).map((r) => r.id)).toEqual([3, 7, 8]);
    } finally {
      again.close();
    }
  });

  it("corrects the session totals an older ledger recorded as costs, once, keeping the totals", () => {
    const path = join(dir, "before-d51.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE tirion_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, night_id TEXT NOT NULL, bug_id TEXT NOT NULL,
      step TEXT NOT NULL, session_id TEXT NOT NULL, exit_code INTEGER NOT NULL, exit_classification TEXT NOT NULL,
      cost_usd_micros INTEGER NOT NULL, permission_decisions INTEGER NOT NULL, at TEXT NOT NULL);
      CREATE TRIGGER tirion_runs_no_update BEFORE UPDATE ON tirion_runs
      BEGIN SELECT RAISE(ABORT, 'tirion runs are append-only'); END;`);
    const insert = old.prepare("INSERT INTO tirion_runs VALUES (NULL, 'n', 'bt-black-3925', ?, ?, 0, 'success', ?, 0, ?)");
    // The triage session first, then the bug's session, with one verify retry recorded out of id
    // order (time order decides) and a lone run of a third session.
    insert.run("triage", `${SESSION}-triage`, 776_962, "2026-12-21T02:53:17.204Z");
    insert.run("reproduce", SESSION, TOTALS[0] as number, "2026-12-21T02:56:28.682Z");
    insert.run("verify", SESSION, TOTALS[1] as number, "2026-12-21T02:57:23.515Z");
    insert.run("verify", SESSION, TOTALS[3] as number, "2026-12-21T06:35:29.530Z");
    insert.run("verify", SESSION, TOTALS[2] as number, "2026-12-21T06:33:05.206Z");
    insert.run("fix-1", SESSION, TOTALS[4] as number, "2026-12-21T06:37:03.208Z");
    old.close();

    const read = () => {
      const reopened = openLedger(path);
      try {
        return listTirionRuns(reopened, "n").map((r) => [r.step, r.costUsdMicros, r.sessionCostUsdMicros, r.costBasis]);
      } finally {
        closeLedger(reopened);
      }
    };
    const corrected = [
      ["triage", 776_962, 776_962, "session_total"],
      ["reproduce", OWN[0], TOTALS[0], "session_total"],
      ["verify", OWN[1], TOTALS[1], "session_diff"],
      ["verify", OWN[3], TOTALS[3], "session_diff"],
      ["verify", OWN[2], TOTALS[2], "session_diff"],
      ["fix-1", OWN[4], TOTALS[4], "session_diff"],
    ];
    expect(read()).toEqual(corrected);
    // A second open changes nothing.
    expect(read()).toEqual(corrected);

    const reopened = openLedger(path);
    try {
      expect(bugCostMicros(reopened, "n", "bt-black-3925")).toBe(776_962 + 3_259_888);
      expect(() => reopened.db.exec("UPDATE tirion_runs SET cost_usd_micros = 0")).toThrow("tirion runs are append-only");
      // A new run without a turn cost continues from the corrected session's last total.
      reopened.db.exec("PRAGMA foreign_keys = OFF");
      const next = recordTirionRun(reopened, "n", { ...run, bugId: "bt-black-3925", sessionId: SESSION, sessionCostUsdMicros: 3_300_000 });
      expect(next).toEqual({ costUsdMicros: 40_112, costBasis: "session_diff" });
    } finally {
      closeLedger(reopened);
    }
  });
});

describe("checkpoints", () => {
  it("keeps only the latest checkpoint per bug", () => {
    const id = night();
    expect(loadCheckpoint(ledger, id, "1")).toBeUndefined();
    saveCheckpoint(ledger, id, "1", { superstep: 1 });
    saveCheckpoint(ledger, id, "1", { superstep: 2 });
    expect(loadCheckpoint(ledger, id, "1")).toEqual({ superstep: 2 });
    expect(loadCheckpoint(ledger, id, "2")).toBeUndefined();
  });

  it("refuses a checkpoint for a bug that is not queued", () => {
    const id = night();
    expect(() => saveCheckpoint(ledger, id, "nope", {})).toThrow();
  });
});
