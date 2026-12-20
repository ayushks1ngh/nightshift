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
import { bugCostMicros, freezeTest, listTirionRuns, recordTirionRun } from "../src/ledger/index.js";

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
