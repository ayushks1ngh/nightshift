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

  it("counts only the resumes that follow a process that died", () => {
    const kinds = (list: string[]) => list.map((kind) => ({ kind: kind as "start" | "resume" | "end", at: "" }));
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
