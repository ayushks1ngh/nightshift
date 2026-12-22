import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backtestTarget, BACKTEST_BASE } from "../src/backtest/lane.js";
import {
  bankEntry,
  closeLedger,
  deferBug,
  enqueueBugs,
  keepBankHead,
  keepDeadline,
  moveBug,
  openLedgerReadOnly,
  recordBankFix,
  recordNightEvent,
  recordQuotaPause,
  recordTirionRun,
  saveCheckpoint,
  setNote,
  startOrResumeNight,
} from "../src/ledger/index.js";
import { lockPathFor } from "../src/lock.js";
import { REDRAW_MS, watchMain, type WatchDeps } from "../src/watch/cli.js";
import { hhmm } from "../src/watch/frame.js";
import { bankRerunInLog, readLogTail, stepInLog, type LogLine } from "../src/watch/log-tail.js";
import { challengeDetail } from "../src/watch/snapshot.js";
import { clean, fit, widthOf, wrapParts } from "../src/watch/text.js";
import { fullNight, HEAD, openNight, TARGET, UPSTREAM_HEAD, type FixtureNight } from "./fakes/handover-night.js";
import { tempDir } from "./helpers.js";

const START = Date.parse("2026-12-20T21:30:00.000Z");
const time = (minutes: number) => new Date(START + minutes * 60_000);

let temp: ReturnType<typeof tempDir>;
let path: string;
let night: FixtureNight | undefined;

beforeEach(() => {
  temp = tempDir("watch-");
  path = join(temp.dir, "night.sqlite");
  night = undefined;
});

afterEach(() => {
  if (night !== undefined) {
    closeLedger(night.ledger);
  }
  temp.remove();
});

/** A night whose process took the lock at the night's start. */
function running(target?: string): FixtureNight {
  night = openNight(path, target);
  recordNightEvent(night.ledger, night.nightId, "start");
  lock(0);
  return night;
}

const lock = (minutes: number) =>
  writeFileSync(lockPathFor(path), `${JSON.stringify({ pid: 4242, startedAt: time(minutes).toISOString(), command: "night", host: "h" })}\n`);
const alive = { alive: () => true, commandLine: () => ["node", "src/night.ts"] };
const dead = { alive: () => false, commandLine: () => undefined };

function log(lines: readonly (readonly [number, string, string])[], nightId = (night as FixtureNight).nightId): void {
  const file = join(temp.dir, "runs", nightId, "night-shift.log");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.map(([at, scope, message]) => `${time(at).toISOString()} [${scope}] ${message}\n`).join(""));
}

/** `--once` at `minutes` after the start: its exit code, and the frame with its lines. */
async function once(minutes: number, deps: WatchDeps & { columns?: number } = {}, argv: readonly string[] = []) {
  let out = "";
  let err = "";
  const code = await watchMain(["--ledger", path, "--once", ...argv], {
    now: () => time(minutes),
    screen: () => ({ write: (text) => void (out += text), isTTY: false, columns: deps.columns }),
    err: (text) => void (err += text),
    lockDeps: alive,
    runsDir: join(temp.dir, "elsewhere"),
    ...deps,
  });
  return { code, err, text: out, lines: out.trimEnd().split("\n") };
}

/** The lines under a heading, up to the next blank line. */
function section(lines: readonly string[], heading: string): string[] {
  const from = lines.findIndex((l) => l.startsWith(heading));
  const to = lines.indexOf("", from);
  return from === -1 ? [] : lines.slice(from + 1, to === -1 ? undefined : to).map((l) => l.trim());
}

const steps = (...done: string[]) => ({ completedNodeIds: ["input", ...done] });

describe("the frame of a running night", () => {
  it("shows the header, the challenge step, the queue, the gate lane, the log and the footer", async () => {
    const n = running();
    keepDeadline(n.ledger, n.nightId, time(9 * 60 + 30));
    n.queue("black-1", "Trailing comma is lost");
    n.queue("black-2");
    n.queue("black-3");
    n.queue("black-4");
    n.at(10);
    n.walk("black-2", ["triaged", "reproduced", "verified", "fixed", "pr_open"], 2);
    n.pushed("black-2", 7);
    n.at(20);
    recordNightEvent(n.ledger, n.nightId, "resume");
    lock(20);
    n.walk("black-3", [["stopped", "triage: not_bug: fine"]], 1);
    n.walk("black-1", ["triaged", "reproduced", "verified", "fixed"], 2);
    n.run("black-1", "fix-1", 1_250_000);
    setNote(n.ledger, n.nightId, "black-1", "skeptic", { path: "p", text: "x", tests: [{ testId: "a", intent: "i" }, { testId: "b", intent: "i" }] });
    log([
      [0, "night", `starting night ${n.nightId} for ${TARGET} at base x`],
      ...Array.from({ length: 9 }, (_, i) => [i + 1, "black-1", `line ${i + 1}`] as const),
      [30, "black-1", "challenge started"],
    ]);

    const { code, lines } = await once(192);
    expect(code).toBe(0);
    expect(lines.slice(0, 4)).toEqual([
      `HINDSIGHT NIGHT WATCH · ${n.nightId}`,
      "  Running (pid 4242)",
      `  Elapsed 3h 12m · 6h 18m left until ${hhmm(time(570).getTime())}`,
      "  Model quota: working",
    ]);
    expect(section(lines, "WORK LANE")).toEqual([
      "black-1  challenge (step 6 of 7), for 2h 42m",
      "Trailing comma is lost",
      "running 2 Skeptic test(s) without and with the fix",
      "Skeptic: 1 fix(es) challenged · 0 sent back · 0 test(s) kept as proof",
      "0 gap(s)",
    ]);
    expect(section(lines, "QUEUE: 4 bug(s)")).toEqual([
      "queued 1 · triaged 0 · reproduced 0 · verified 0 · located 0 · fixed 1",
      "pr_open 1 · gate_passed 0 · gate_failed 0 · ready_for_review 0 · stopped 1",
    ]);
    expect(section(lines, "GATE LANE")).toEqual(["PR #7  black-2  waits for CI, round 1 of 3, 2h 52m"]);
    const events = section(lines, "LAST 8 LOG EVENTS");
    expect(events).toHaveLength(8);
    expect(events.at(-1)).toMatch(/^\d\d:\d\d:\d\d black-1 challenge started$/);
    expect(lines.at(-1)).toBe("Kills 1 · resumes 1 · cost so far est. $1.2500");
    expect(lines.join("\n")).not.toMatch(/BACKTEST|BUG BANK|(?!\n)\p{Cc}/u);
  });

  it("reads the step from the ledger's checkpoint when there is no log, and shows state changes", async () => {
    const n = running();
    n.queue("black-1");
    n.at(5);
    setNote(n.ledger, n.nightId, "black-1", "started_at", time(5).toISOString());
    expect(section((await once(6)).lines, "WORK LANE")[0]).toBe("black-1  triage (step 1 of 7), for 1m 00s");
    n.walk("black-1", ["triaged", "reproduced", "verified"], 1);
    saveCheckpoint(n.ledger, n.nightId, "black-1", steps("triage", "reproduce", "verify", "locate"));
    const { lines } = await once(10);
    expect(section(lines, "WORK LANE")[0]).toBe("black-1  fix (step 5 of 7), for 2m 00s");
    expect(section(lines, "LAST 8 STATE CHANGES, no log file found").at(-1)).toMatch(/ black-1 reproduced -> verified$/);
  });

  it("shows every kind of gate wait with its round, earlier nights' PRs, and a gate round in the work lane", async () => {
    const n = running();
    n.queue("black-1");
    n.walk("black-1", ["triaged", "reproduced", "verified", "fixed", "pr_open"], 1);
    n.pushed("black-1", 1);
    n.ledger.db.prepare("UPDATE nights SET status = 'finished'").run();
    recordNightEvent(n.ledger, n.nightId, "end");
    n.at(10);
    const second = startOrResumeNight(n.ledger, TARGET, "b").night.id;
    recordNightEvent(n.ledger, second, "start");
    lock(9);
    const ids = ["black-2", "black-3", "black-4", "black-5"];
    enqueueBugs(n.ledger, second, ids.map((id) => ({ id, title: id })));
    for (const id of ids) {
      for (const state of ["triaged", "reproduced", "verified", "fixed", "pr_open"] as const) {
        moveBug(n.ledger, second, id, state);
      }
      setNote(n.ledger, second, id, "head_sha", HEAD);
    }
    n.at(20);
    setNote(n.ledger, second, "black-2", "ci_passed", { sha: HEAD, at: time(20).toISOString() });
    // CI passed for the head of an earlier round only.
    setNote(n.ledger, second, "black-3", "ci_passed", { sha: "old", at: time(20).toISOString() });
    moveBug(n.ledger, second, "black-4", "gate_passed");
    moveBug(n.ledger, second, "black-5", "gate_failed", "coverage");
    moveBug(n.ledger, second, "black-5", "fixed");
    moveBug(n.ledger, second, "black-5", "pr_open");
    moveBug(n.ledger, second, "black-5", "gate_failed", "coverage");
    log([[21, "black-5", "fix started"]], second);
    const { lines } = await once(25);
    expect(lines[0]).toContain(second);
    expect(section(lines, "GATE LANE")).toEqual([
      "no PR  black-2  waits for SonarQube gate, round 1 of 3, 5m 00s",
      "no PR  black-3  waits for CI, round 1 of 3, 15m 00s",
      "no PR  black-4  waits for gate comment, round 1 of 3, 5m 00s",
      "no PR  black-5  waits for the Fixer, round 2 of 3, 5m 00s",
      "PR #1  black-1  waits for CI, round 1 of 3, 20m 00s (earlier night)",
    ]);
    expect(section(lines, "WORK LANE")[0]).toBe("black-5  fix (step 5 of 7), gate round 3, for 4m 00s");
    // The same bug from the ledger alone.
    log([], second);
    setNote(n.ledger, second, "black-5", "started_at", time(11).toISOString());
    expect(section((await once(25)).lines, "WORK LANE")[0]).toBe("black-5  fix (step 5 of 7), gate round 3, for 5m 00s");
    moveBug(n.ledger, second, "black-5", "fixed");
    const pushing = await once(25);
    expect(section(pushing.lines, "WORK LANE")[0]).toBe("black-5  publish (step 7 of 7), gate round 3, for 5m 00s");
    expect(pushing.text).toContain("black-5  waits for a new push, round 3 of 3");
  });

  it("shows a quota pause with its time, the bug that waits, and deferred bugs", async () => {
    const n = running();
    n.queue("black-1");
    n.queue("black-2");
    n.at(30);
    recordQuotaPause(n.ledger, n.nightId, { bugId: "black-1", resetsAt: time(88).toISOString(), resumeAt: time(90).toISOString() });
    deferBug(n.ledger, n.nightId, "black-2", time(40).toISOString());
    // The process that hit the quota died; the new one only waits.
    log([[31, "night", `resuming night ${n.nightId} for ${TARGET} at base x`]]);
    const { lines } = await once(35);
    expect(lines).toContain(`  Model quota: paused until ${hhmm(time(90).getTime())} (55m 00s left)`);
    expect(section(lines, "WORK LANE")[0]).toBe("black-1  triage (step 1 of 7), waits for the model quota");
    expect(section(lines, "QUEUE").join(" ")).toContain(`1 deferred, the next until ${hhmm(time(40).getTime())}`);
    expect((await once(91)).text).toContain(", about to resume");
  });

  it("shows the bank's rerun while it goes on, then its bisects, then its result", async () => {
    const n = running();
    keepBankHead(n.ledger, n.nightId, TARGET, UPSTREAM_HEAD);
    n.banked(11, "fixed_upstream");
    n.banked(12, "still_broken");
    n.banked(13, "cant_tell", "another commit");
    let { lines } = await once(3);
    expect(section(lines, "BUG BANK")).toEqual(["Rerunning: 2 of 3 test(s) at upstream eeeeeeeeeeee", "1 still broken · 1 fixed upstream · 0 changed · 0 can't tell"]);
    expect(section(lines, "WORK LANE")).toEqual(["Waiting for the bug bank's rerun"]);

    n.banked(13, "changed");
    log([[1, "night", "bug bank: rerunning 3 banked test(s) at x"]]);
    ({ lines } = await once(3));
    expect(section(lines, "BUG BANK")[0]).toBe("Rerun: all 3 test(s) at upstream eeeeeeeeeeee; finding 1 fixing commit(s)");

    recordBankFix(n.ledger, TARGET, { nightId: n.nightId, bugId: "black-11", bankId: bankEntry(n.ledger, TARGET, "black-11")?.id as number, testSha: "s", headSha: UPSTREAM_HEAD, found: false, reason: "r" });
    log([[1, "night", "bug bank: rerunning 3 banked test(s) at x"], [2, "night", "queued 0 new bug(s)"]]);
    ({ lines } = await once(3));
    expect(section(lines, "BUG BANK")[0]).toBe("Rerun done: 3 of 3 test(s) at upstream eeeeeeeeeeee");
    expect(section(lines, "WORK LANE")).toEqual(["Idle"]);
  });

  it("shows the backtest that fills the night, its step, its score and its cost", async () => {
    const n = running();
    n.at(5);
    const bt = startOrResumeNight(n.ledger, backtestTarget(TARGET), BACKTEST_BASE).night.id;
    expect((await once(6)).text).not.toContain("BACKTEST");
    recordNightEvent(n.ledger, bt, "start");
    enqueueBugs(n.ledger, bt, ["bt-1", "bt-2", "bt-3"].map((id) => ({ id, title: id })));
    setNote(n.ledger, bt, "bt-1", "score", { verdict: "matches maintainers" });
    recordTirionRun(n.ledger, bt, { bugId: "bt-1", step: "fix", sessionId: "s", exitCode: 0, exitClassification: "success", costUsdMicros: 500_000, permissionDecisions: 0 });
    log([[6, "bt-1", "publish skipped"]]);
    let { lines } = await once(7);
    expect(section(lines, `BACKTEST LANE: ${bt}`)).toEqual(["1 of 3 past bug(s) scored, 1 match the maintainers' tests", "Between bugs"]);
    expect(lines.at(-1)).toContain("backtest est. $0.5000");

    log([[7, "bt-2", "fix started"]]);
    ({ lines } = await once(8));
    expect(section(lines, "BACKTEST LANE")[1]).toBe("bt-2  fix (step 5 of 7), for 1m 00s");
    expect(section(lines, "WORK LANE")).toEqual(["Idle"]);

    setNote(n.ledger, bt, "bt-2", "started_at", time(5).toISOString());
    log([[7, "bt-2", "fix started"], [8, "bt-2", "fix done, now fixed"]]);
    expect(section((await once(9)).lines, "BACKTEST LANE")[1]).toBe("bt-2  setting up its workspace, for 4m 00s");
    n.at(8);
    moveBug(n.ledger, bt, "bt-2", "stopped", "triage: not_bug: x");
    expect(section((await once(9)).lines, "BACKTEST LANE")[1]).toBe("bt-2  hidden scorer, for 1m 00s");
    recordQuotaPause(n.ledger, n.nightId, { bugId: "bt-3", resetsAt: time(88).toISOString(), resumeAt: time(90).toISOString() });
    expect(section((await once(9)).lines, "BACKTEST LANE")[1]).toBe("bt-3  triage (step 1 of 7), waits for the model quota");
    // The live night is the one shown, though the backtest night was touched last.
    expect(lines[0]).toContain(n.nightId);
  });

  it("shows a backtest night on its own in the backtest lane", async () => {
    const n = running(backtestTarget(TARGET));
    n.queue("bt-1");
    log([[1, "bt-1", "triage started"]]);
    const { lines } = await once(2);
    expect(section(lines, "WORK LANE")).toEqual(["A backtest night: its bugs are in the backtest lane"]);
    expect(section(lines, "BACKTEST LANE")[1]).toBe("bt-1  triage (step 1 of 7), for 1m 00s");
    expect(lines.at(-1)).toBe("Kills 0 · resumes 0 · cost so far est. $0.0000");
  });

  it("lets no title or log text send the terminal a command, and keeps every line within the width", async () => {
    const n = running();
    n.queue("black-1", "\x1b[2J\x1b]0;owned\x07 \u202e修正修正 " + "字".repeat(80));
    log([[1, "black-1", "triage started"], [2, "black-1", `tirion said \x1b[31mred\x9b1m\r${"x".repeat(200)}`]]);
    for (const columns of [80, 40, 20, undefined]) {
      const { lines, text } = await once(3, { columns });
      expect(text.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(Math.max(...lines.map(widthOf))).toBeLessThanOrEqual(columns ?? 80);
    }
  });
});

describe("a night that is not running", () => {
  it("shows one that has ended, with the time it took and no work in progress", async () => {
    night = fullNight(path);
    const { code, lines, text } = await once(2000, { lockDeps: dead });
    expect(code).toBe(0);
    expect(lines[1]).toBe(`  Ended at ${hhmm(time(482).getTime())}`);
    expect(lines[2]).toBe("  Elapsed 8h 02m · no deadline (--until)");
    expect(text).not.toContain("Model quota");
    expect(section(lines, "WORK LANE")).toEqual(["Idle", "Skeptic: 1 fix(es) challenged · 1 sent back · 1 test(s) kept as proof", "1 gap(s)"]);
    expect(section(lines, "BUG BANK")).toEqual(["Rerun done: 3 of 3 test(s) at upstream eeeeeeeeeeee", "1 still broken · 2 fixed upstream · 0 changed · 0 can't tell"]);
    expect(section(lines, "GATE LANE")).toEqual(["No PR is waiting"]);
    expect(lines.at(-1)).toBe("Kills 1 · resumes 1 · cost so far est. $1.0000");

    // A new process works on another night, or has not reached the ledger yet.
    lock(1990);
    expect((await once(2000)).lines[1]).toContain("a night process is running or starting (pid 4242)");
  });

  it("says when the quota ended the night", async () => {
    const n = running();
    keepDeadline(n.ledger, n.nightId, time(60));
    n.at(50);
    recordQuotaPause(n.ledger, n.nightId, { resetsAt: time(120).toISOString(), resumeAt: time(122).toISOString(), endsNight: true });
    recordNightEvent(n.ledger, n.nightId, "end");
    const { lines } = await once(70);
    expect(lines[2]).toBe(`  Elapsed 50m 00s · deadline was ${hhmm(time(60).getTime())}`);
    expect(lines[3]).toBe(`  Model quota: used up; it resets at ${hhmm(time(120).getTime())} · that ended the night`);
    expect((await once(130)).text).not.toContain("Model quota");
  });

  it("says when the night was killed, and which step it interrupted", async () => {
    const n = running();
    keepDeadline(n.ledger, n.nightId, time(3));
    n.queue("black-1");
    log([[1, "black-1", "triage started"]]);
    const { lines } = await once(5, { lockDeps: dead });
    expect(lines[1]).toBe("  Not running: its last process was killed; the same command resumes it");
    expect(lines[2]).toContain(`past its deadline, ${hhmm(time(3).getTime())}`);
    expect(section(lines, "WORK LANE")[0]).toBe("black-1  triage (step 1 of 7), interrupted");
    expect(lines.at(-1)).toMatch(/^Kills 1 · resumes 0/);
  });

  it("says when a signal stopped the night, and counts no kill for it", async () => {
    const n = running();
    n.at(4);
    recordNightEvent(n.ledger, n.nightId, "stopped", "SIGINT");
    const { lines } = await once(5, { lockDeps: dead });
    expect(lines[1]).toBe(`  Stopped by SIGINT at ${hhmm(time(4).getTime())}; the same command resumes it`);
    expect(lines.at(-1)).toMatch(/^Kills 0 · resumes 0/);
    // The process is still on its way out, with the lock in hand.
    expect((await once(5)).lines[1]).toContain("Stopped by SIGINT");
    n.at(6);
    recordNightEvent(n.ledger, n.nightId, "resume");
    lock(6);
    const resumed = await once(7);
    expect(resumed.lines[1]).toBe("  Running (pid 4242)");
    expect(resumed.lines.at(-1)).toMatch(/^Kills 0 · resumes 1/);
  });

  it("shows a night by id, and refuses one that is not in the ledger", async () => {
    const n = running();
    expect((await once(1, {}, ["--night", n.nightId])).lines[0]).toContain(n.nightId);
    const missing = await once(1, {}, ["--night", "nope"]);
    expect(missing).toMatchObject({ code: 2, text: "" });
    expect(missing.err).toContain(`error: night nope is not in ${path}`);
  });

  it("reads a ledger from an older version, which lacks the newer tables", async () => {
    const old = new DatabaseSync(path);
    old.exec(
      `CREATE TABLE nights (id TEXT PRIMARY KEY, target TEXT, base_sha TEXT, started_at TEXT, status TEXT);
       CREATE TABLE bugs (night_id TEXT, bug_id TEXT, title TEXT, position INTEGER, state TEXT, stop_reason TEXT, gate_rounds INTEGER, updated_at TEXT);
       CREATE TABLE events (id INTEGER PRIMARY KEY, night_id TEXT, bug_id TEXT, from_state TEXT, to_state TEXT, reason TEXT, at TEXT);
       INSERT INTO nights VALUES ('n1', 'o/r', 'abc', '2026-12-20T21:30:00.000Z', 'finished');
       INSERT INTO bugs VALUES ('n1', 'b1', 'Old', 1, 'stopped', 'why', 0, '2026-12-20T21:40:00.000Z');
       INSERT INTO events VALUES (1, 'n1', 'b1', 'queued', 'stopped', 'why', '2026-12-20T21:40:00.000Z');`,
    );
    old.close();
    const { code, lines } = await once(60);
    expect(code).toBe(0);
    expect(lines[1]).toContain("Ended at");
    expect(lines[2]).toContain("Elapsed 10m 00s");
    expect(lines.join("\n")).toMatch(/b1 queued -> stopped: why/);
  });
});

describe("watching does not touch the night", () => {
  it("creates nothing for a missing ledger, and says so", async () => {
    const { code, text } = await once(0);
    expect(code).toBe(1);
    expect(text).toContain("No ledger at");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(lockPathFor(path))).toBe(false);
  });

  it("says when the ledger has no night yet, or is not a ledger", async () => {
    new DatabaseSync(path).close();
    writeFileSync(path, "");
    expect(await once(0)).toMatchObject({ code: 1, text: expect.stringContaining("No night in") as string });
    writeFileSync(path, "not a database, but long enough to be read as one".repeat(50));
    expect(await once(0)).toMatchObject({ code: 1, text: expect.stringContaining("Could not read") as string });
  });

  it("leaves the ledger file and the lock as they were, and cannot write", async () => {
    night = fullNight(path);
    closeLedger(night.ledger);
    lock(0);
    const hash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
    const before = [hash(path), hash(lockPathFor(path))];
    expect((await once(10, { lockDeps: dead })).code).toBe(0);
    expect([hash(path), hash(lockPathFor(path))]).toEqual(before);
    const ledger = openLedgerReadOnly(path);
    expect(() => recordNightEvent(ledger, night?.nightId as string, "end")).toThrow(/readonly/);
    closeLedger(ledger);
  });
});

describe("the live view", () => {
  const live = (argv: readonly string[], deps: WatchDeps & { rows?: number } = {}) => {
    const writes: string[] = [];
    const signals = new EventEmitter();
    let err = "";
    const done = watchMain(["--ledger", path, ...argv], {
      now: () => time(5),
      screen: () => ({ write: (text) => void writes.push(text), isTTY: true, columns: 80, rows: deps.rows ?? 50 }),
      err: (text) => void (err += text),
      env: {},
      lockDeps: alive,
      redrawMs: 5,
      signals,
      ...deps,
    });
    return { writes, signals, done, err: () => err };
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 400 && !check(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(check()).toBe(true);
  };

  it("waits for a ledger, follows the night, and on Ctrl-C restores the terminal and exits 0", async () => {
    const view = live([]);
    await until(() => view.writes.some((w) => w.includes("No ledger at")));
    running();
    await until(() => view.writes.some((w) => w.includes("Running (pid 4242)")));
    view.signals.emit("SIGINT");
    expect(await view.done).toBe(0);
    expect(view.writes[0]).toBe("\x1b[?1049h\x1b[?25l");
    expect(view.writes.at(-1)).toBe("\x1b[?25h\x1b[?1049l");
    expect(view.writes[1]?.startsWith("\x1b[H")).toBe(true);
    expect(view.writes[1]?.endsWith("\x1b[J")).toBe(true);
    expect(view.signals.listenerCount("SIGINT") + view.signals.listenerCount("SIGTERM")).toBe(0);
    expect(REDRAW_MS).toBe(1000);
  });

  it("fits a short terminal, the footer kept, and has no colour with NO_COLOR", async () => {
    night = fullNight(path);
    for (const rows of [24, 12, 3]) {
      const view = live([], { rows, env: { NO_COLOR: "1" } });
      await until(() => view.writes.length > 1);
      view.signals.emit("SIGTERM");
      expect(await view.done).toBe(0);
      const lines = (view.writes[1] as string).split("\r\n");
      expect(lines.length).toBeLessThanOrEqual(rows);
      expect(lines.at(-1)).toContain("Kills 1");
      expect(view.writes[1]).not.toMatch(/\p{Cc}\[\d+m/u);
    }
  });

  it("colours a terminal, and ends with exit 2 for an unknown night", async () => {
    running();
    const view = live([]);
    await until(() => view.writes.length > 1);
    view.signals.emit("SIGINT");
    await view.done;
    expect(view.writes[1]).toContain("\x1b[32m  Running");
    const wrong = live(["--night", "nope"]);
    expect(await wrong.done).toBe(2);
    expect(wrong.writes.at(-1)).toBe("\x1b[?25h\x1b[?1049l");
    expect(wrong.err()).toContain("night nope is not in");
  });

  it.each([
    [["--nope"], 'unknown argument "--nope"'],
    [["--night"], "--night needs a night id"],
    [["--ledger", "--once"], "--ledger needs a path"],
    [["--night", "a", "--night", "b"], "--night was given more than once"],
  ])("refuses %j", async (argv, why) => {
    let err = "";
    expect(await watchMain(argv, { err: (text) => void (err += text) })).toBe(2);
    expect(err).toContain(why);
    expect(err).toContain("usage: npm run watch");
  });
});

describe("the log's tail", () => {
  const l = (scope: string, message: string): LogLine => ({ at: "2026-12-20T21:30:00.000Z", scope, message });

  it("reads only the end, whole lines, and skips the rest of a long message", () => {
    const file = join(temp.dir, "x.log");
    writeFileSync(file, `${time(0).toISOString()} [night] first\n${time(1).toISOString()} [b] second\n  continued\n${time(2).toISOString()} [b] third\n`);
    expect(readLogTail(file)?.map((x) => x.message)).toEqual(["first", "second", "third"]);
    expect(readLogTail(file, 60)?.map((x) => x.message)).toEqual(["third"]);
    expect(readLogTail(join(temp.dir, "none.log"))).toBeUndefined();
  });

  it("knows the step in progress, and what ends it", () => {
    const started = l("a", "fix started");
    const step = { bugId: "a", step: "fix", at: started.at };
    expect(stepInLog([])).toBeUndefined();
    expect(stepInLog([started, l("b", "fix done, now fixed"), l("a", "model quota exhausted; pausing until x")])).toEqual(step);
    for (const end of ["fix done, now fixed", "fix skipped", "stopped at fix: x", "stopping: error: x", "workflow ended at fixed", "gate round ended at fixed", "outside error; deferred until x", "deferred until x, staying y"]) {
      expect(stepInLog([started, l("a", end)])).toBe("none");
    }
    expect(stepInLog([started, l("night", "resuming night n for o/r at base x")])).toBe("none");
    expect(stepInLog([started, l("night", "resuming backtest night n to fill the time")])).toEqual(step);
  });

  it("knows whether the bank's rerun is going on", () => {
    const rerun = l("night", "bug bank: rerunning 3 banked test(s) at x");
    expect(bankRerunInLog([l("night", "heartbeat")])).toBeUndefined();
    expect(bankRerunInLog([rerun, l("b", "bug bank: upstream issue 1 still broken")])).toBe(true);
    expect(bankRerunInLog([rerun, l("night", "queued 2 new bug(s)")])).toBe(false);
  });
});

describe("small parts", () => {
  it("tells how far the Skeptic got", () => {
    const test = { testId: "t", intent: "i" };
    expect(challengeDetail(undefined)).toContain("writing tests");
    expect(challengeDetail({ path: "p", tests: [test] })).toBe("running 1 Skeptic test(s) without and with the fix");
    expect(challengeDetail({ path: "p", tests: [{ ...test, outcome: "regression" }], sentBack: true })).toContain("back with the Fixer");
    expect(challengeDetail({ path: "p", tests: [{ ...test, outcome: "gap" }], done: true })).toBe("Skeptic: 1 test: 0 extra proof, 1 gap, 0 regressions");
    expect(challengeDetail({ path: "p", tests: [], rejected: "bad" })).toContain("answer rejected");
  });

  it("measures, cuts and wraps text by terminal columns", () => {
    expect(clean("a\x1b[31m\tb\n\u200bc")).toBe("a [31m b c");
    expect(widthOf("a字e\u0301")).toBe(4);
    expect(fit("abcdef", 4)).toBe("abc…");
    expect(fit("字字字", 4)).toBe("字…");
    expect(wrapParts(["aaa", "bbb", "ccc"], 9)).toEqual(["aaa · bbb", "ccc"]);
  });
});
