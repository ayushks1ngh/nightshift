import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeCase, mineOnly } from "../src/backtest/mine-only.js";
import type { BacktestCase } from "../src/backtest/miner.js";
import { closeLedger, enqueueBugs, openLedger, setNote, startOrResumeNight } from "../src/ledger/index.js";
import { getTarget } from "../src/target/config.js";
import { tempDir } from "./helpers.js";

const PACKAGING = getTarget("ayushks1ngh/packaging");
const fixed = () => new Date("2026-12-22T01:02:03.004Z");

const kase = (issue: number): BacktestCase => ({
  issue: { number: issue, title: `bug ${issue}`, body: "", url: `https://x/${issue}`, closedAt: "2026-06-01T00:00:00Z" },
  pr: issue + 3,
  mergeSha: `${issue}`.padEnd(40, "m"),
  baseSha: `${issue}`.padEnd(40, "b"),
  testFiles: [`tests/test_${issue}.py`],
});

describe("mineOnly", () => {
  let temp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    temp = tempDir("mine-only-");
  });
  afterEach(() => temp.remove());

  function run(options: { fresh?: boolean; ledgerPath: string; limit?: number }) {
    const lines: string[] = [];
    const asked: number[] = [];
    const mine = async (limit: number) => {
      asked.push(limit);
      return [kase(931), kase(928), kase(900)];
    };
    const result = mineOnly({ config: PACKAGING, mine, limit: options.limit ?? 2, fresh: options.fresh, ledgerPath: options.ledgerPath, log: { now: fixed, write: (t) => lines.push(t) } });
    return { result, lines, asked };
  }

  it("lists the cases a backtest night would queue, with their bases, and writes no ledger", async () => {
    const ledgerPath = join(temp.dir, "scratch.sqlite");
    const { result, lines, asked } = run({ fresh: true, ledgerPath });
    expect((await result).map((c) => c.issue.number)).toEqual([931, 928]);
    expect(asked).toEqual([2]);
    expect(lines).toEqual([
      `2026-12-22T01:02:03.004Z [bt-packaging-931] mine-only: case: upstream PR 934, base 931bbbbbbbbb, merge 931mmmmmmmmm; maintainers' tests: tests/test_931.py\n`,
      `2026-12-22T01:02:03.004Z [bt-packaging-928] mine-only: case: upstream PR 931, base 928bbbbbbbbb, merge 928mmmmmmmmm; maintainers' tests: tests/test_928.py\n`,
      "2026-12-22T01:02:03.004Z [night] mine-only: 2 case(s) a backtest night of ayushks1ngh/packaging would queue; nothing queued, no Tirion call\n",
    ]);
    expect(existsSync(ledgerPath)).toBe(false);
  });

  it("leaves out what earlier backtest nights settled, unless fresh", async () => {
    const ledgerPath = join(temp.dir, "night.sqlite");
    const ledger = openLedger(ledgerPath);
    try {
      const { night } = startOrResumeNight(ledger, "backtest:ayushks1ngh/packaging", "history");
      enqueueBugs(ledger, night.id, [{ id: "bt-packaging-931", title: "t" }]);
      setNote(ledger, night.id, "bt-packaging-931", "score", { verdict: "matches maintainers", detail: "d", oracle: [], ourTestAgrees: "yes", agreeDetail: "a" });
    } finally {
      closeLedger(ledger);
    }
    const settled = run({ ledgerPath });
    expect((await settled.result).map((c) => c.issue.number)).toEqual([928, 900]);
    expect(settled.asked).toEqual([3]);
    expect(settled.lines[2]).toBe(
      "2026-12-22T01:02:03.004Z [bt-packaging-931] mine-only: left out (an earlier backtest night already scored it): upstream PR 934, base 931bbbbbbbbb, merge 931mmmmmmmmm; maintainers' tests: tests/test_931.py\n",
    );
    const fresh = run({ ledgerPath, fresh: true });
    expect((await fresh.result).map((c) => c.issue.number)).toEqual([931, 928]);
  });

  it("leaves out a case whose fix is already a case", async () => {
    const lines: string[] = [];
    const mine = async () => [kase(931), { ...kase(928), pr: 934 }];
    const queue = await mineOnly({ config: PACKAGING, mine, limit: 5, fresh: true, ledgerPath: join(temp.dir, "none.sqlite"), log: { now: fixed, write: (t) => lines.push(t) } });
    expect(queue.map((c) => c.issue.number)).toEqual([931]);
    expect(lines[1]).toContain("[bt-packaging-928] mine-only: left out (its fix, PR 934, is already a case (issue 931)): upstream PR 934");
  });

  it("describes a case in one line", () => {
    expect(describeCase({ ...kase(1), testFiles: ["tests/a.py", "tests/b.py"] })).toBe(
      "upstream PR 4, base 1bbbbbbbbbbb, merge 1mmmmmmmmmmm; maintainers' tests: tests/a.py, tests/b.py",
    );
  });
});
