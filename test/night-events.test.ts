import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bugsWithNote,
  closeLedger,
  crashResumes,
  enqueueBugs,
  getNight,
  keepDeadline,
  listNightEvents,
  nightIdFor,
  openLedger,
  openLedgerReadOnly,
  recordNightEvent,
  setNote,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { tempDir } from "./helpers.js";

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clock: Date;

beforeEach(() => {
  temp = tempDir("night-events-");
  clock = new Date("2026-12-20T21:30:00.000Z");
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => clock });
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

describe("night events", () => {
  it("records start, resume and end in order, and refuses to change them", () => {
    const { night } = startOrResumeNight(ledger, "octocat/hello-world", "abc");
    recordNightEvent(ledger, night.id, "start");
    clock = new Date("2026-12-20T22:00:00.000Z");
    recordNightEvent(ledger, night.id, "resume");
    expect(listNightEvents(ledger, night.id)).toEqual([
      { kind: "start", at: "2026-12-20T21:30:00.000Z" },
      { kind: "resume", at: "2026-12-20T22:00:00.000Z" },
    ]);
    expect(() => ledger.db.exec("DELETE FROM night_events")).toThrow("night events are append-only");
    expect(() => ledger.db.exec("UPDATE night_events SET kind = 'end'")).toThrow("night events are append-only");
  });

  it("records a stop with its signal, and refuses one without", () => {
    const { night } = startOrResumeNight(ledger, "octocat/hello-world", "abc");
    recordNightEvent(ledger, night.id, "stopped", "SIGINT");
    expect(listNightEvents(ledger, night.id)).toEqual([{ kind: "stopped", at: "2026-12-20T21:30:00.000Z", signal: "SIGINT" }]);
    expect(() => ledger.db.prepare("INSERT INTO night_events (night_id, kind, at) VALUES (?, 'stopped', 't')").run(night.id)).toThrow(/CHECK constraint failed/);
  });

  it("rebuilds an older ledger's events once to allow a stop, keeping every row and append-only", () => {
    const path = join(temp.dir, "before-d61.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE nights (id TEXT PRIMARY KEY, target TEXT NOT NULL, base_sha TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL);
      INSERT INTO nights VALUES ('n', 'o/r', 'abc', '2026-12-21T16:00:00.000Z', 'running');
      CREATE TABLE night_events (id INTEGER PRIMARY KEY AUTOINCREMENT, night_id TEXT NOT NULL REFERENCES nights (id),
        kind TEXT NOT NULL CHECK (kind IN ('start', 'resume', 'end')), at TEXT NOT NULL);
      CREATE TRIGGER night_events_no_update BEFORE UPDATE ON night_events BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;
      CREATE TRIGGER night_events_no_delete BEFORE DELETE ON night_events BEGIN SELECT RAISE(ABORT, 'night events are append-only'); END;
      INSERT INTO night_events VALUES (4, 'n', 'start', '2026-12-21T16:00:00.000Z');
      INSERT INTO night_events VALUES (9, 'n', 'resume', '2026-12-21T19:02:00.000Z');`);
    old.close();
    const kept = [
      { kind: "start", at: "2026-12-21T16:00:00.000Z" },
      { kind: "resume", at: "2026-12-21T19:02:00.000Z" },
    ];
    // The live view only reads, so it must cope with the older table as it is.
    const reader = openLedgerReadOnly(path);
    expect(listNightEvents(reader, "n")).toEqual(kept);
    closeLedger(reader);
    for (const more of [1, 2]) {
      const upgraded = openLedger(path, { now: () => clock });
      try {
        recordNightEvent(upgraded, "n", "stopped", "SIGTERM");
        const events = listNightEvents(upgraded, "n");
        expect(events.slice(0, 2)).toEqual(kept);
        expect(events).toHaveLength(2 + more);
        expect(upgraded.db.prepare("SELECT id FROM night_events ORDER BY id").all().map((row) => row.id)).toEqual([4, 9, 10, 11].slice(0, 2 + more));
        expect(() => upgraded.db.exec("DELETE FROM night_events")).toThrow("night events are append-only");
        expect(() => upgraded.db.exec("UPDATE night_events SET at = 'x'")).toThrow("night events are append-only");
      } finally {
        closeLedger(upgraded);
      }
    }
  });

  it("counts only the resumes that follow a process that died", () => {
    const kinds = (list: string[]) => list.map((kind) => ({ kind: kind as "start" | "resume" | "end" | "stopped", at: "" }));
    expect(crashResumes(kinds(["start", "stopped", "resume", "resume", "end"]))).toBe(1);
    expect(crashResumes(kinds(["start", "end", "resume", "end"]))).toBe(0);
    expect(crashResumes(kinds(["start", "resume", "resume", "end", "resume"]))).toBe(2);
    expect(crashResumes(kinds(["resume"]))).toBe(0);
    expect(crashResumes([])).toBe(0);
  });
});

describe("deadline", () => {
  it("is set once and kept when a restart asks for another", () => {
    const { night } = startOrResumeNight(ledger, "octocat/hello-world", "abc");
    expect(keepDeadline(ledger, night.id, undefined)).toBeUndefined();
    expect(keepDeadline(ledger, night.id, new Date("2026-12-21T04:00:00.000Z"))).toBe("2026-12-21T04:00:00.000Z");
    expect(keepDeadline(ledger, night.id, new Date("2026-12-21T09:00:00.000Z"))).toBe("2026-12-21T04:00:00.000Z");
    expect(keepDeadline(ledger, night.id, undefined)).toBe("2026-12-21T04:00:00.000Z");
    expect(getNight(ledger, night.id)?.deadline).toBe("2026-12-21T04:00:00.000Z");
  });

  it("adds the deadline column to a ledger made before it existed", () => {
    const path = join(temp.dir, "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec(
      "CREATE TABLE nights (id TEXT PRIMARY KEY, target TEXT NOT NULL, base_sha TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL);" +
        "INSERT INTO nights VALUES ('n1', 'o/r', 'abc', '2026-12-19T21:00:00.000Z', 'running');",
    );
    old.close();
    const upgraded = openLedger(path);
    try {
      expect(getNight(upgraded, "n1")).toEqual({ id: "n1", target: "o/r", baseSha: "abc", startedAt: "2026-12-19T21:00:00.000Z", status: "running" });
      expect(keepDeadline(upgraded, "n1", new Date("2026-12-20T04:00:00.000Z"))).toBe("2026-12-20T04:00:00.000Z");
    } finally {
      closeLedger(upgraded);
    }
  });
});

describe("backtest nights", () => {
  it("get their own id and queue, and notes are found across a target's nights", () => {
    expect(nightIdFor("backtest:ayushks1ngh/black", "2026-12-20T21:30:00.000Z")).toBe("2026-12-20-backtest-ayushks1ngh-black");
    const live = startOrResumeNight(ledger, "ayushks1ngh/black", "abc").night;
    const backtest = startOrResumeNight(ledger, "backtest:ayushks1ngh/black", "history").night;
    expect(backtest.id).not.toBe(live.id);
    enqueueBugs(ledger, backtest.id, [{ id: "bt-black-1", title: "one" }]);
    enqueueBugs(ledger, live.id, [{ id: "black-2", title: "two" }]);
    setNote(ledger, backtest.id, "bt-black-1", "score", { verdict: "differs" });
    setNote(ledger, live.id, "black-2", "score", { verdict: "differs" });
    expect([...bugsWithNote(ledger, "backtest:ayushks1ngh/black", "score")]).toEqual(["bt-black-1"]);
  });
});
