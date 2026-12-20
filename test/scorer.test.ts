import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BacktestCase } from "../src/backtest/miner.js";
import { scoreBug, testSelector, type ScoreInput } from "../src/backtest/scorer.js";
import { extractCommit, historyFreeWorkspace, rootCommit, type Workspace } from "../src/backtest/workspace.js";
import { getTarget } from "../src/target/config.js";
import type { Clone } from "../src/target/git.js";
import type { TestCase } from "../src/target/junit.js";
import { countTests, type TestRun } from "../src/target/run-tests.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const config = getTarget("ayushks1ngh/black");
const FROZEN = "tests/hindsight/test_bt_black_1.py";
const commit = (dir: string, message: string) => {
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "add", "--all");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", message);
  return git(dir, "rev-parse", "HEAD");
};
const write = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

let temp: ReturnType<typeof tempDir>;
let clone: Clone;
let base: string;
let merge: string;
/** Makes the fake test run say "cannot run" when the code's VALUE is this. */
let cannotRunAt: { value: string; reason: string } | undefined;

/**
 * A stand-in for pytest: each test file present in the workspace is one test, which passes when the
 * `VALUE` in `src/black/__init__.py` equals the file's `EXPECT <n>` (a file without one always passes).
 */
async function fakeRunTests(worktree: string, selector: string | readonly string[]): Promise<TestRun> {
  const value = /VALUE = (\d)/.exec(readFileSync(join(worktree, "src/black/__init__.py"), "utf8"))?.[1] ?? "";
  const empty = { tests: [], counts: countTests([]), durationMs: 1, output: "" };
  if (cannotRunAt?.value === value) {
    return { ...empty, status: "cannot_run", reason: cannotRunAt.reason };
  }
  const selectors = typeof selector === "string" ? [selector] : selector;
  const files = ["tests/test_a.py", "tests/test_fix.py", FROZEN].filter((file) => existsSync(join(worktree, file)));
  const tests: TestCase[] = files
    .filter((file) => selectors.some((s) => file.startsWith(s.split("::")[0] as string)))
    .map((file) => {
      const expect = /EXPECT (\d)/.exec(readFileSync(join(worktree, file), "utf8"))?.[1];
      const passed = expect === undefined || expect === value;
      return { id: `${file}::test`, outcome: passed ? "passed" : "failed", message: passed ? "" : "assert", text: "" };
    });
  const counts = countTests(tests);
  return { tests, counts, durationMs: 1, output: "", status: counts.failed > 0 ? "fail" : "pass" };
}

beforeEach(() => {
  temp = tempDir("scorer-");
  const dir = makeRepo(join(temp.dir, "clone"));
  write(dir, "src/black/__init__.py", "VALUE = 1\n");
  base = commit(dir, "base");
  write(dir, "src/black/__init__.py", "VALUE = 2\n");
  write(dir, "tests/test_fix.py", "# EXPECT 2\n");
  merge = commit(dir, "Fix the bug (#9)");
  git(dir, "checkout", "--quiet", "--detach", base);
  clone = { dir, config };
  cannotRunAt = undefined;
});

afterEach(() => {
  temp.remove();
});

const kase = (testFiles = ["tests/test_fix.py"]): BacktestCase => ({
  issue: { number: 1, title: "t", body: "b", url: "u", closedAt: "2026-12-01T00:00:00Z" },
  pr: 9,
  mergeSha: merge,
  baseSha: base,
  testFiles,
});

/** The agent's workspace with our fix (`VALUE = <fix>`) and a frozen test that expects `<expect>`, both committed. */
async function agentWith(fix: string | undefined, expect = "2"): Promise<Workspace> {
  const ws = await historyFreeWorkspace(clone, base, join(temp.dir, "bug", "work"), { fresh: true });
  write(ws.dir, FROZEN, `# EXPECT ${expect}\n`);
  commit(ws.dir, "Add reproduction test");
  if (fix !== undefined) {
    write(ws.dir, "src/black/__init__.py", `VALUE = ${fix}\n`);
    commit(ws.dir, "Hindsight fix");
  }
  return ws;
}

const input = (agent: Workspace | undefined, extra: Partial<ScoreInput> = {}): ScoreInput => ({
  clone,
  kase: kase(),
  agent,
  fixed: true,
  frozen: { testPath: FROZEN, testId: `${FROZEN}::test` },
  python: "/usr/bin/python3",
  baseline: { passed: 1, failed: 0, skipped: 0, failingIds: [] },
  testDir: "tests",
  dir: join(temp.dir, "bug"),
  runTests: fakeRunTests,
  ...extra,
});

describe("history-free workspace", () => {
  it("holds the base's files and exactly one commit, so the fix cannot be found in it", async () => {
    const ws = await historyFreeWorkspace(clone, base, join(temp.dir, "ws"));
    expect(git(ws.dir, "log", "--oneline").split("\n")).toHaveLength(1);
    expect(git(ws.dir, "log", "-1", "--format=%s")).toBe(`Backtest base ${base.slice(0, 12)}`);
    expect(ws.root).toBe(git(ws.dir, "rev-parse", "HEAD"));
    expect(readFileSync(join(ws.dir, "src/black/__init__.py"), "utf8")).toBe("VALUE = 1\n");
    expect(existsSync(join(ws.dir, "tests/test_fix.py"))).toBe(false);
    expect(() => git(ws.dir, "cat-file", "-e", merge)).toThrow();
    expect(git(ws.dir, "status", "--porcelain")).toBe("");
  });

  it("is reused with the agent's work after a restart, and rebuilt when fresh is asked", async () => {
    const dir = join(temp.dir, "ws");
    const first = await historyFreeWorkspace(clone, base, dir);
    write(dir, "src/black/__init__.py", "VALUE = 5\n");
    commit(dir, "agent work");
    const again = await historyFreeWorkspace(clone, base, dir);
    expect(again.root).toBe(first.root);
    expect(await rootCommit(dir)).toBe(first.root);
    expect(readFileSync(join(dir, "src/black/__init__.py"), "utf8")).toBe("VALUE = 5\n");
    const fresh = await historyFreeWorkspace(clone, base, dir, { fresh: true });
    expect(readFileSync(join(fresh.dir, "src/black/__init__.py"), "utf8")).toBe("VALUE = 1\n");
    expect(git(dir, "log", "--oneline").split("\n")).toHaveLength(1);
  });

  it("leaves nothing behind when the commit does not exist", async () => {
    const dir = join(temp.dir, "ws");
    await expect(historyFreeWorkspace(clone, "f".repeat(40), dir)).rejects.toThrow(/could not build a workspace at ffffffffffff/);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.partial`)).toBe(false);
  });

  it("extracts only the named files of a commit", async () => {
    const dir = join(temp.dir, "only");
    mkdirSync(dir);
    await extractCommit(clone, merge, dir, ["tests/test_fix.py"]);
    expect(readFileSync(join(dir, "tests/test_fix.py"), "utf8")).toBe("# EXPECT 2\n");
    expect(existsSync(join(dir, "src"))).toBe(false);
  });
});

describe("testSelector", () => {
  it("runs test modules themselves, and the whole folder when a data file changed", () => {
    expect(testSelector(["tests/test_a.py", "tests/util_test.py"], "tests")).toEqual(["tests/test_a.py", "tests/util_test.py"]);
    expect(testSelector(["tests/test_format.py", "tests/data/cases/new.py"], "tests")).toEqual(["tests"]);
  });
});

describe("scoreBug", () => {
  it("matches maintainers when their tests fail at the base and pass with our fix", async () => {
    const agent = await agentWith("2");
    const score = await scoreBug(input(agent));
    expect(score).toEqual({
      verdict: "matches maintainers",
      detail: "with our fix, 1 maintainers' test(s) that failed at the base pass",
      oracle: ["tests/test_fix.py::test"],
      ourTestAgrees: "yes",
      agreeDetail: "our frozen test passes on the real fix",
    });
    // The agent's workspace never saw the maintainers' test, and the scorer's workspaces are gone.
    expect(existsSync(join(agent.dir, "tests/test_fix.py"))).toBe(false);
    expect(git(agent.dir, "status", "--porcelain")).toBe("");
    expect(existsSync(join(temp.dir, "bug", "score"))).toBe(false);
    expect(existsSync(join(temp.dir, "bug", "score-real"))).toBe(false);
  });

  it("differs when a maintainers' test still fails with our fix", async () => {
    const score = await scoreBug(input(await agentWith("3", "3")));
    expect(score.verdict).toBe("differs");
    expect(score.detail).toBe("with our fix, 1 of the maintainers' tests fail: tests/test_fix.py::test");
    expect(score).toMatchObject({ ourTestAgrees: "no", agreeDetail: "our frozen test fails on the real fix" });
  });

  it("cannot score when the maintainers' tests cannot run with our fix", async () => {
    cannotRunAt = { value: "4", reason: "timed out after 900 s" };
    const score = await scoreBug(input(await agentWith("4")));
    expect(score).toMatchObject({ verdict: "cannot score", detail: "the maintainers' tests could not run with our fix: timed out after 900 s" });
  });

  it("cannot score when the maintainers' tests cannot run at the base for a reason other than collection", async () => {
    cannotRunAt = { value: "1", reason: "pytest exited 4" };
    const score = await scoreBug(input(await agentWith("2")));
    expect(score).toMatchObject({ verdict: "cannot score", detail: "the maintainers' tests could not run at the base: pytest exited 4" });
  });

  it("counts a test that cannot be collected at the base as failing there", async () => {
    cannotRunAt = { value: "1", reason: "collection error in tests/test_fix.py: ImportError" };
    const score = await scoreBug(input(await agentWith("2")));
    expect(score).toMatchObject({ verdict: "matches maintainers", oracle: [], detail: "with our fix, the maintainers' tests (not collectable at the base) pass" });
  });

  it("is an invalid oracle when the maintainers' tests already pass at the base", async () => {
    const score = await scoreBug(input(await agentWith("2"), { kase: kase(["tests/test_a.py"]) }));
    expect(score).toMatchObject({ verdict: "invalid oracle", detail: "the maintainers' tests do not fail at the base", ourTestAgrees: "yes" });
  });

  it("is an invalid oracle when they fail at the base only where the baseline already fails", async () => {
    const baseline = { passed: 1, failed: 1, skipped: 0, failingIds: ["tests/test_fix.py::test"] };
    expect((await scoreBug(input(await agentWith("2"), { baseline }))).verdict).toBe("invalid oracle");
  });

  it("says no fix when our checks accepted none, and n/a without a frozen test", async () => {
    const score = await scoreBug(input(await agentWith(undefined), { fixed: false, frozen: undefined }));
    expect(score).toEqual({
      verdict: "no fix",
      detail: "our checks accepted no fix",
      oracle: ["tests/test_fix.py::test"],
      ourTestAgrees: "n/a",
      agreeDetail: "no frozen test",
    });
    expect((await scoreBug(input(await agentWith(undefined)))).detail).toBe("our fix changes nothing under src/");
    expect((await scoreBug(input(undefined))).verdict).toBe("no fix");
  });
});
