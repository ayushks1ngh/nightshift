import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, getBaseline, openLedger, type Ledger } from "../src/ledger/index.js";
import { describeBaseline, ensureBaseline } from "../src/target/baseline.js";
import { getTarget } from "../src/target/config.js";
import type { Clone } from "../src/target/git.js";
import type { TestRun } from "../src/target/run-tests.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clone: Clone;
let base: string;

beforeEach(() => {
  temp = tempDir("baseline-");
  ledger = openLedger(join(temp.dir, "night.sqlite"));
  clone = { dir: makeRepo(join(temp.dir, "clone")), config: BLACK };
  base = git(clone.dir, "rev-parse", "HEAD");
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

const SUITE: TestRun = {
  status: "fail",
  tests: [
    { id: "tests.test_a::test_a", outcome: "passed", message: "", text: "" },
    { id: "tests.test_b::test_b", outcome: "failed", message: "flaky", text: "" },
    { id: "tests.test_c::test_c", outcome: "error", message: "fixture", text: "" },
    { id: "tests.test_d::test_d", outcome: "skipped", message: "", text: "" },
  ],
  counts: { total: 4, passed: 1, failed: 1, error: 1, skipped: 1 },
  durationMs: 1,
  output: "",
};

describe("ensureBaseline", () => {
  it("runs the full suite once in a clean worktree at the base, stores it, and reuses it", async () => {
    const runs: { worktree: string; selector: string; timeoutMs: number; head: string }[] = [];
    const logs: string[] = [];
    const options = {
      worktreesRoot: join(temp.dir, "worktrees"),
      log: (m: string) => logs.push(m),
      runTests: async (worktree: string, selector: string | readonly string[], timeoutMs: number) => {
        runs.push({ worktree, selector: String(selector), timeoutMs, head: git(worktree, "rev-parse", "HEAD") });
        return SUITE;
      },
    };
    const env = { dir: "/env", python: "/env/bin/python" };
    const first = await ensureBaseline(ledger, BLACK, clone, env, base, options);
    expect(first).toEqual({ passed: 1, failed: 2, skipped: 1, failingIds: ["tests.test_b::test_b", "tests.test_c::test_c"] });
    expect(runs).toEqual([{ worktree: expect.stringContaining("baseline-"), selector: "tests", timeoutMs: 15 * 60_000, head: base }]);
    expect(existsSync(runs[0]?.worktree as string)).toBe(false);
    expect(getBaseline(ledger, BLACK.key, base)).toEqual(first);
    expect(await ensureBaseline(ledger, BLACK, clone, env, base, options)).toEqual(first);
    expect(runs).toHaveLength(1);
    expect(logs.at(-1)).toBe(`reusing the baseline at ${base.slice(0, 12)}: ${describeBaseline(first)}`);
    expect(describeBaseline(first)).toBe("1 passed, 2 failed (tests.test_b::test_b, tests.test_c::test_c), 1 skipped");
  });

  it("throws with the reason when the suite cannot run, and stores nothing", async () => {
    const runTests = async (): Promise<TestRun> => ({ ...SUITE, status: "cannot_run", reason: "pytest exited 4" });
    await expect(
      ensureBaseline(ledger, BLACK, clone, { dir: "", python: "python" }, base, { worktreesRoot: join(temp.dir, "w"), runTests }),
    ).rejects.toThrow(`the full suite could not run at the base ${base.slice(0, 12)}: pytest exited 4`);
    expect(getBaseline(ledger, BLACK.key, base)).toBeUndefined();
    expect(describeBaseline({ passed: 3, failed: 0, skipped: 0, failingIds: [] })).toBe("3 passed, 0 failed, 0 skipped");
  });
});
