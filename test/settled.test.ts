import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ORACLE_CANNOT_RUN, type Score } from "../src/backtest/scorer.js";
import { MAX_RUN_ERROR_NIGHTS, runErrorOf, settledCases } from "../src/backtest/settled.js";
import { closeLedger, enqueueBugs, finishNight, openLedger, setNote, startOrResumeNight, type Ledger } from "../src/ledger/index.js";
import { tempDir } from "./helpers.js";

const TARGET = "backtest:ayushks1ngh/black";
const BASELINE = (dir: string) => `the full suite could not run at the base d078e8eee282: no test report (exit 3): ENOENT: no such file or directory, open '/tmp/${dir}/junit.xml'`;
const score = (verdict: Score["verdict"], detail: string): Score => ({ verdict, detail, oracle: [], ourTestAgrees: "n/a", agreeDetail: "" });

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;

beforeEach(() => {
  temp = tempDir("settled-");
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date("2026-12-21T21:30:00.000Z") });
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

/** One finished backtest night with a score per bug. */
function night(scores: Record<string, Score>): string {
  const { night: n } = startOrResumeNight(ledger, TARGET, "history");
  enqueueBugs(ledger, n.id, Object.keys(scores).map((id) => ({ id, title: id })));
  for (const [id, s] of Object.entries(scores)) {
    setNote(ledger, n.id, id, "score", s);
  }
  finishNight(ledger, n.id);
  return n.id;
}

describe("runErrorOf", () => {
  it("names a baseline error or an oracle that cannot run at the base, without its paths", () => {
    expect(runErrorOf(score("cannot score", BASELINE("hs-junit-a")))).toBe(
      "the full suite could not run at the base d078e8eee282: no test report (exit 3): ENOENT: no such file or directory, open '<path>'",
    );
    // As the scorer recorded it before D54, when it threw on the baseline.
    expect(runErrorOf(score("cannot score", `the scorer failed: ${BASELINE("hs-junit-b")}`))).toBe(runErrorOf(score("cannot score", BASELINE("x"))));
    expect(runErrorOf(score("cannot score", `${ORACLE_CANNOT_RUN}: pytest exited 4 in tests/test_black.py`))).toBe(`${ORACLE_CANNOT_RUN}: pytest exited 4 in tests/test_black.py`);
  });

  it("is undefined for a verdict, and for errors that are not about running at the base", () => {
    expect(runErrorOf(score("no fix", BASELINE("a")))).toBeUndefined();
    expect(runErrorOf(score("cannot score", "the maintainers' tests could not run with our fix: pytest exited 2"))).toBeUndefined();
    expect(runErrorOf(score("cannot score", "the scorer failed: disk full"))).toBeUndefined();
  });
});

describe("settledCases", () => {
  it("settles a case with a verdict, even after run errors, and never one with run errors alone", () => {
    night({ "bt-black-1": score("cannot score", BASELINE("a")), "bt-black-2": score("cannot score", BASELINE("b")) });
    night({ "bt-black-1": score("differs", "1 fails") });
    const { settled, capped } = settledCases(ledger, TARGET);
    expect([...settled]).toEqual(["bt-black-1"]);
    expect(capped.size).toBe(0);
  });

  it(`leaves a case out after the same run error on ${MAX_RUN_ERROR_NIGHTS} nights, not after two different ones`, () => {
    const first = night({ "bt-black-1": score("cannot score", BASELINE("a")), "bt-black-2": score("cannot score", BASELINE("a")) });
    const second = night({ "bt-black-1": score("cannot score", `the scorer failed: ${BASELINE("b")}`), "bt-black-2": score("cannot score", `${ORACLE_CANNOT_RUN}: pytest exited 4`) });
    const { settled, capped } = settledCases(ledger, TARGET);
    expect(settled.size).toBe(0);
    expect([...capped.keys()]).toEqual(["bt-black-1"]);
    expect(capped.get("bt-black-1")).toBe(`the same run error on 2 earlier nights (${first}, ${second}): ${runErrorOf(score("cannot score", BASELINE("c")))}`);
    // Other targets' nights do not count.
    expect(settledCases(ledger, "backtest:someone/else")).toEqual({ settled: new Set(), capped: new Map() });
  });
});
