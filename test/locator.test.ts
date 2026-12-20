import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BISECT_BAD,
  BISECT_GOOD,
  BISECT_SKIP,
  bisectExitCode,
  bisectStep,
  bisectWorktreePath,
  locate,
  releaseTags,
  testCommit,
  type StepCheck,
} from "../src/roles/locator.js";
import { getTarget } from "../src/target/config.js";
import type { Clone } from "../src/target/git.js";
import type { TestCase } from "../src/target/junit.js";
import type { TestRun } from "../src/target/run-tests.js";
import { git, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const TEST_PATH = "tests/hindsight/test_black_9.py";
const TEST_ID = `${TEST_PATH}::test_bug`;

function run(status: TestRun["status"], tests: Partial<TestCase>[] = [], reason?: string): TestRun {
  const full = tests.map((t) => ({ id: "tests.hindsight.test_black_9::test_bug", outcome: "failed" as const, message: "", text: "", ...t }));
  return {
    status,
    tests: full,
    counts: { total: full.length, passed: 0, failed: 0, error: 0, skipped: 0 },
    durationMs: 1,
    output: "",
    ...(reason === undefined ? {} : { reason }),
  };
}

const check = (r: TestRun, importsOwnCode = true): StepCheck => ({
  run: r,
  testId: TEST_ID,
  testPath: TEST_PATH,
  expectedSymptom: "wrong   output",
  importsOwnCode,
});

describe("bisectExitCode", () => {
  it("is good only when the test ran and passed", () => {
    expect(bisectExitCode(check(run("pass", [{ outcome: "passed" }])))).toBe(BISECT_GOOD);
  });

  it("is bad only when the test fails with the frozen symptom", () => {
    expect(bisectExitCode(check(run("fail", [{ message: "AssertionError", text: "got wrong\noutput here" }])))).toBe(BISECT_BAD);
  });

  it.each([
    ["black cannot be imported at the commit", check(run("fail", [{ message: "wrong output" }]), false)],
    ["the test cannot run", check(run("cannot_run", [], "collection error"))],
    ["the test did not run", check(run("fail", []))],
    ["the run passed but the test was skipped", check(run("pass", [{ outcome: "skipped" }]))],
    ["the test errors", check(run("fail", [{ outcome: "error", message: "wrong output" }]))],
    ["the test fails differently", check(run("fail", [{ message: "AssertionError: something else" }]))],
    ["the test fails with an import error", check(run("fail", [{ message: "ImportError: wrong output" }]))],
  ])("is skip when %s", (_, input) => {
    expect(bisectExitCode(input)).toBe(BISECT_SKIP);
  });
});

describe("releaseTags", () => {
  it("keeps release versions, newest first", () => {
    expect(releaseTags(["22.1.0", "v23.1", "24.10.1", "19.10b0", "24.2.0", "24.2", "", "23.12.1", "nope"])).toEqual([
      "24.10.1",
      "24.2.0",
      "24.2",
      "23.12.1",
      "22.1.0",
    ]);
  });
});

/**
 * A stand-in for the environment's python: `-c` runs the real python3 (the import check), and
 * `-m pytest` writes a JUnit report from the `STATE` in the checked-out `src/black/__init__.py`:
 * `good` passes, `bad` fails with the symptom, `other` fails some other way.
 */
const FAKE_PYTHON = `#!/bin/sh
if [ "$1" = "-c" ]; then exec python3 "$@"; fi
for a in "$@"; do case "$a" in --junitxml=*) xml="\${a#--junitxml=}";; esac; done
state=$(sed -n "s/^STATE = '\\(.*\\)'$/\\1/p" src/black/__init__.py)
case "$state" in
  good) body='' ; code=0 ;;
  bad) body='<failure message="AssertionError: wrong output">wrong output</failure>' ; code=1 ;;
  *) body='<failure message="AssertionError: other">other</failure>' ; code=1 ;;
esac
printf '<testsuite><testcase classname="tests.hindsight.test_black_9" name="test_bug">%s</testcase></testsuite>' "$body" > "$xml"
exit $code
`;

describe("locate", () => {
  let temp: ReturnType<typeof tempDir>;
  let clone: Clone;
  let python: string;
  let bugWorktree: string;

  beforeEach(() => {
    temp = tempDir("locate-");
    python = join(temp.dir, "python");
    writeFileSync(python, FAKE_PYTHON, { mode: 0o755 });
    bugWorktree = join(temp.dir, "bug");
    mkdirSync(join(bugWorktree, "tests", "hindsight"), { recursive: true });
    writeFileSync(join(bugWorktree, TEST_PATH), "def test_bug():\n    assert False\n");
    const dir = join(temp.dir, "clone");
    mkdirSync(join(dir, "src", "black"), { recursive: true });
    git(dir, "init", "--quiet", "--initial-branch=main");
    clone = { dir, config: BLACK };
  });

  afterEach(() => temp.remove());

  /** One commit per entry: the black `STATE` (or broken code), a subject, and an optional tag. Returns the shas. */
  function history(commits: [state: string, subject: string, tag?: string][]): string[] {
    return commits.map(([state, subject, tag]) => {
      const code = `# ${subject}\n${state === "broken" ? "STATE = (\n" : `STATE = '${state}'\n`}`;
      writeFileSync(join(clone.dir, "src", "black", "__init__.py"), code);
      git(clone.dir, "add", ".");
      git(clone.dir, "-c", "user.name=Ann", "-c", "user.email=a@x", "commit", "--quiet", "-m", subject);
      if (tag !== undefined) {
        git(clone.dir, "tag", tag);
      }
      return git(clone.dir, "rev-parse", "HEAD");
    });
  }

  const input = (base: string, logs: string[]) => ({
    clone,
    nightId: "night-1",
    bugId: "black-9",
    base,
    bugWorktree,
    testPath: TEST_PATH,
    testId: TEST_ID,
    expectedSymptom: "wrong output",
    python,
    log: (message: string) => logs.push(message),
    worktreesRoot: join(temp.dir, "worktrees"),
  });

  it(
    "finds a passing release, bisects to the culprit with skips, and cleans up",
    async () => {
      const shas = history([
        ["good", "one", "1.0"],
        ["good", "two", "1.1b0"],
        ["bad", "three: the culprit", "2.0"],
        ["broken", "four"],
        ["bad", "five"],
      ]);
      const base = shas.at(-1) as string;
      // A bisect worktree left behind by a killed run is cleared first.
      git(clone.dir, "worktree", "add", "--detach", bisectWorktreePath(join(temp.dir, "worktrees"), "night-1", "black-9"), base);
      const logs: string[] = [];
      const result = await locate(input(base, logs));
      // The whole result, so a failure shows the reason when nothing was located.
      expect(result).toEqual({
        located: true,
        goodTag: "1.0",
        culprit: { sha: shas[2], subject: "three: the culprit", author: "Ann", date: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
        bisectLog: expect.stringContaining("git bisect start"),
      });
      expect(logs).toEqual([
        "locate: at release 2.0 the frozen test fails with the symptom",
        "locate: at release 1.0 the frozen test passes",
      ]);
      expect(existsSync(bisectWorktreePath(join(temp.dir, "worktrees"), "night-1", "black-9"))).toBe(false);
      expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);
      expect(git(clone.dir, "status", "--porcelain")).toBe("");
    },
    60_000,
  );

  it(
    "says the bisect named no single commit when only skipped commits are left",
    async () => {
      const shas = history([
        ["good", "one", "1.0"],
        ["broken", "two"],
        ["bad", "three", "2.0"],
        ["bad", "four"],
      ]);
      const result = await locate(input(shas.at(-1) as string, []));
      expect(result).toEqual({
        located: false,
        reason: expect.stringMatching(/^bisect named no single commit \(git bisect run exited \d+\)/),
        goodTag: "1.0",
        bisectLog: expect.stringContaining(`# skip: [${shas[1]}]`),
      });
      expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);
    },
    60_000,
  );

  it("says not a regression when no release passes, naming the oldest tried", async () => {
    const shas = history([
      ["other", "one", "0.9"],
      ["bad", "two", "1.0"],
      ["bad", "three"],
    ]);
    const logs: string[] = [];
    expect(await locate(input(shas.at(-1) as string, logs))).toEqual({ located: false, reason: "not a regression: fails at 0.9" });
    expect(logs).toEqual([
      "locate: at release 1.0 the frozen test fails with the symptom",
      "locate: at release 0.9 the frozen test cannot run (skip)",
    ]);
    expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("says not a regression without any release tag", async () => {
    const shas = history([["bad", "one", "v1"]]);
    expect(await locate(input(shas[0] as string, []))).toEqual({ located: false, reason: "not a regression: no release tag to compare with" });
  });

  it("stops looking when the time limit is over", async () => {
    const shas = history([
      ["good", "one", "1.0"],
      ["bad", "two", "2.0"],
    ]);
    const result = await locate({ ...input(shas[1] as string, []), timeLimitMs: -1 });
    expect(result).toEqual({ located: false, reason: "timed out looking for a release where the test passes (tried up to 2.0)" });
  });
});

describe("testCommit and bisectStep", () => {
  let temp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    temp = tempDir("bisect-step-");
    writeFileSync(join(temp.dir, "frozen.py"), "def test_bug(): pass\n");
  });
  afterEach(() => temp.remove());

  const args = () => ({
    worktree: temp.dir,
    frozenCopy: join(temp.dir, "frozen.py"),
    testPath: TEST_PATH,
    testId: TEST_ID,
    expectedSymptom: "wrong output",
    python: "python3",
    timeoutMs: 10_000,
  });

  it("skips a commit whose black cannot be imported, without running the test", async () => {
    let ran = false;
    const code = await testCommit(args(), {
      exec: async () => ({ code: 1, stdout: "", stderr: "ModuleNotFoundError: No module named 'black'", timedOut: false }),
      runTests: async () => {
        ran = true;
        return run("pass");
      },
    });
    expect(code).toBe(BISECT_SKIP);
    expect(ran).toBe(false);
    // The frozen copy is removed again, so the next checkout is clean.
    expect(existsSync(join(temp.dir, TEST_PATH))).toBe(false);
  });

  it("maps a run to its exit code and reports it", async () => {
    writeFileSync(join(temp.dir, "args.json"), JSON.stringify(args()));
    const out: string[] = [];
    const code = await bisectStep(join(temp.dir, "args.json"), (text) => out.push(text), {
      exec: async () => ({ code: 0, stdout: `${join(temp.dir, "src", "black", "__init__.py")}\n`, stderr: "", timedOut: false }),
      runTests: async () => run("fail", [{ message: "wrong output" }]),
    });
    expect(code).toBe(BISECT_BAD);
    expect(out).toEqual(["hindsight bisect: bad: the frozen test fails with the symptom\n"]);
  });

  it("skips when the args file is missing or the run throws", async () => {
    const out: string[] = [];
    expect(await bisectStep(join(temp.dir, "nope.json"), (text) => out.push(text))).toBe(BISECT_SKIP);
    writeFileSync(join(temp.dir, "args.json"), JSON.stringify(args()));
    const thrown = await bisectStep(join(temp.dir, "args.json"), () => undefined, {
      exec: async () => {
        throw new Error("spawn failed");
      },
    });
    expect(thrown).toBe(BISECT_SKIP);
    expect(out[0]).toContain("skip");
  });
});
