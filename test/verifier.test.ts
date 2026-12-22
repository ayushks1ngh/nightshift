import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, enqueueBugs, getBug, openLedger, startOrResumeNight, type Ledger } from "../src/ledger/index.js";
import {
  checkReproduction,
  MAX_VERIFY_RETRIES,
  normalizeSpace,
  previewProblem,
  reproTestPath,
  setupProblem,
  sha256File,
  verifyReproduction,
  type Reproduction,
  type Verdict,
} from "../src/roles/verifier.js";
import { getTarget } from "../src/target/config.js";
import type { TestCase } from "../src/target/junit.js";
import { countTests, type TestRun } from "../src/target/run-tests.js";
import { git, makeRepo, tempDir } from "./helpers.js";

const PATH = "tests/hindsight/test_black_7.py";
const ID = `${PATH}::test_bug`;
const JUNIT_ID = "tests.hindsight.test_black_7::test_bug";
const REPRO: Reproduction = { testPath: PATH, testId: ID, expectedSymptom: "x = (1,)" };

let temp: ReturnType<typeof tempDir>;
let worktree: string;
let base: string;

beforeEach(() => {
  temp = tempDir("verify-");
  worktree = makeRepo(join(temp.dir, "wt"));
  base = git(worktree, "rev-parse", "HEAD");
});

afterEach(() => temp.remove());

function writeTest(content = "def test_bug():\n    assert False\n"): void {
  mkdirSync(join(worktree, "tests", "hindsight"), { recursive: true });
  writeFileSync(join(worktree, PATH), content);
}

function testRun(status: TestRun["status"], tests: Partial<TestCase>[] = [], reason?: string): TestRun {
  const full = tests.map((t) => ({ id: JUNIT_ID, outcome: "failed" as const, message: "", text: "", ...t }));
  return { status, tests: full, counts: countTests(full), durationMs: 1, output: "pytest output", ...(reason ? { reason } : {}) };
}

async function check(repro: Partial<Reproduction>, run: TestRun = testRun("fail")): Promise<Verdict> {
  return checkReproduction({ worktree, base, expectedPath: PATH, repro: { ...REPRO, ...repro }, runTests: async () => run });
}

const failing = (message: string, text = "") => testRun("fail", [{ message, text }]);

describe("checkReproduction", () => {
  beforeEach(() => writeTest());

  it("accepts a test that fails with the symptom, whitespace normalised", async () => {
    const run = failing("AssertionError: assert", "E   - x =   (1,)\nE   + x = 1,\n\ntests/hindsight/test_black_7.py:3: AssertionError");
    expect(await check({ expectedSymptom: "x  =\n(1,)" }, run)).toMatchObject({ ok: true, failure: expect.stringContaining("(1,)") });
  });

  it("passes the test id and time limit to runTests", async () => {
    const seen: unknown[] = [];
    await checkReproduction({
      worktree,
      base,
      expectedPath: PATH,
      repro: REPRO,
      timeoutMs: 1234,
      runTests: async (...args) => {
        seen.push(args);
        return failing("x = (1,)");
      },
    });
    expect(seen).toEqual([[worktree, ID, 1234]]);
  });

  const rejects = async (repro: Partial<Reproduction>, run: TestRun, reason: string) => {
    const verdict = await check(repro, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? "" : verdict.reason).toContain(reason);
  };

  it("rejects another path, a test id outside the file and an empty symptom", async () => {
    await rejects({ testPath: "tests/test_x.py" }, failing("x = (1,)"), `must be the new file ${PATH}`);
    await rejects({ testId: "tests/test_format.py::test_y" }, failing("x = (1,)"), "must name a test in");
    await rejects({ expectedSymptom: "  \n" }, failing("x = (1,)"), "expectedSymptom is empty");
  });

  it("rejects any change besides the new file", async () => {
    writeFileSync(join(worktree, "tests", "test_a.py"), "changed");
    await rejects({}, failing("x = (1,)"), `the worktree changes ${PATH}, tests/test_a.py`);
  });

  it("rejects when the file is missing or committed changes touch other files", async () => {
    git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "rm", "--quiet", "tests/test_a.py");
    git(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "drop");
    await rejects({}, failing("x = (1,)"), "tests/test_a.py");
  });

  it("rejects when nothing changed", async () => {
    git(worktree, "clean", "-fdq");
    await rejects({}, failing("x = (1,)"), "the worktree changes nothing");
  });

  it("rejects a test that cannot run, passes, did not run, or errors", async () => {
    await rejects({}, testRun("cannot_run", [], "collection error in x"), "could not run: collection error in x");
    await rejects({}, testRun("pass", [{ outcome: "passed" }]), "passes on the current code");
    await rejects({}, testRun("fail", [{ id: "tests.hindsight.test_black_7::test_other" }]), "did not run");
    await rejects({}, testRun("fail", []), "the tests that ran were none");
    await rejects({}, testRun("fail", [{ outcome: "error", message: "failed on setup" }]), "ended as error, not failed");
  });

  it.each([
    ["ImportError: cannot import name 'x'", "ImportError"],
    ["ModuleNotFoundError: No module named 'blak'", "ModuleNotFoundError"],
    ["SyntaxError: invalid syntax", "SyntaxError"],
    ["NameError: name 'Mode' is not defined", "NameError"],
  ])("rejects a failure with %s", async (message, kind) => {
    await rejects({ expectedSymptom: "x" }, failing(message), `fails with ${kind}`);
    expect(await check({ expectedSymptom: "x" }, failing(message))).toMatchObject({ lessons: [{ kind: "setup_error", error: kind }] });
  });

  it("rejects a missing fixture and an AttributeError raised in the test file", async () => {
    await rejects({ expectedSymptom: "x" }, failing("x", "fixture 'mode' not found"), "fixture that does not exist");
    const inTest = `E   AttributeError: module 'black' has no attribute 'Mod'\n\n${PATH}:4: AttributeError`;
    await rejects({ expectedSymptom: "Mod" }, failing("AttributeError: x", inTest), "AttributeError raised in the test file");
  });

  it("accepts an AttributeError raised inside black itself", async () => {
    const inBlack = "E   AttributeError: 'Leaf' object has no attribute 'children'\n\nsrc/black/linegen.py:99: AttributeError";
    expect(await check({ expectedSymptom: "has no attribute 'children'" }, failing("AttributeError", inBlack))).toMatchObject({ ok: true });
  });

  it("rejects a failure without the symptom", async () => {
    await rejects({ expectedSymptom: "something else" }, failing("x = (1,)"), 'does not contain the expected symptom "something else"');
  });
});

describe("helpers", () => {
  it("names the test file after the bug", () => {
    expect(reproTestPath(getTarget("ayushks1ngh/black"), "black-4321")).toBe("tests/hindsight/test_black_4321.py");
  });

  it("normalises whitespace", () => {
    expect(normalizeSpace("  a \n\t b ")).toBe("a b");
  });

  it("finds nothing wrong with an ordinary assertion", () => {
    expect(setupProblem("AssertionError: assert 'a' == 'b'", PATH)).toBeUndefined();
  });
});

describe("verifyReproduction", () => {
  let ledger: Ledger;
  let nightId: string;
  let logs: string[];

  beforeEach(() => {
    ledger = openLedger(join(temp.dir, "night.sqlite"));
    nightId = startOrResumeNight(ledger, "ayushks1ngh/black", base).night.id;
    enqueueBugs(ledger, nightId, [{ id: "black-7", title: "t" }]);
    logs = [];
    writeTest();
  });

  afterEach(() => closeLedger(ledger));

  function input(verdicts: Verdict[], retriesUsed = 0) {
    const reasons: string[] = [];
    const checked: Reproduction[] = [];
    return {
      reasons,
      checked,
      options: {
        ledger,
        nightId,
        bugId: "black-7",
        worktree,
        base,
        expectedPath: PATH,
        first: REPRO,
        retriesUsed,
        log: (message: string) => logs.push(message),
        check: async (repro: Reproduction) => {
          checked.push(repro);
          return verdicts.shift() ?? { ok: false, reason: "still wrong" };
        },
        retry: async (reason: string) => {
          reasons.push(reason);
          return { ...REPRO, expectedSymptom: `try ${reasons.length}` };
        },
      },
    };
  }

  it(`stops after ${MAX_VERIFY_RETRIES} retries with the last reason`, async () => {
    const { options, reasons, checked } = input([{ ok: false, reason: "first\ndetail" }]);
    const outcome = await verifyReproduction(options);
    expect(outcome).toEqual({ accepted: false, reason: "reproduction rejected after 2 retries: still wrong" });
    expect(reasons).toEqual(["first\ndetail", "still wrong"]);
    expect(checked.map((r) => r.expectedSymptom)).toEqual(["x = (1,)", "try 1", "try 2"]);
    expect(getBug(ledger, nightId, "black-7")?.frozenTestSha).toBeUndefined();
    expect(logs[0]).toBe("reproduction rejected: first");
  });

  it("never grants more retries than the ledger says are left", async () => {
    const { options, reasons } = input([], MAX_VERIFY_RETRIES);
    expect((await verifyReproduction(options)).accepted).toBe(false);
    expect(reasons).toEqual([]);
  });

  it("freezes and commits the test once accepted, and is safe to run again", async () => {
    const { options } = input([{ ok: false, reason: "symptom missing" }, { ok: true }]);
    const outcome = await verifyReproduction(options);
    const sha = sha256File(join(worktree, PATH));
    expect(outcome).toMatchObject({ accepted: true, sha256: sha, repro: { expectedSymptom: "try 1" } });
    expect(getBug(ledger, nightId, "black-7")).toMatchObject({ testPath: PATH, frozenTestSha: sha });
    expect(git(worktree, "log", "-1", "--format=%an <%ae>|%s")).toBe(
      "Hindsight <hindsight@users.noreply.github.com>|Add reproduction test for black-7",
    );
    expect(outcome.accepted && outcome.commit).toBe(git(worktree, "rev-parse", "HEAD"));
    const again = await verifyReproduction(input([{ ok: true }]).options);
    expect(again.accepted && again.commit).toBe(git(worktree, "rev-parse", "HEAD"));
  });

  it("rejects a style bug's test without preview before running it, and accepts the rewrite with preview on", async () => {
    const preview = getTarget("ayushks1ngh/black").preview;
    const { options, reasons, checked } = input([{ ok: true }]);
    const outcome = await verifyReproduction({
      ...options,
      preview,
      retry: async (reason: string) => {
        reasons.push(reason);
        writeTest("import black\n\ndef test_bug():\n    assert black.format_str('x', mode=black.Mode(preview=True)) == 'y'\n");
        return REPRO;
      },
    });
    expect(outcome.accepted).toBe(true);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain(`nothing in ${PATH} turns preview on`);
    // Only the rewrite was run.
    expect(checked).toHaveLength(1);
  });

  it("checks a test for preview only for a style bug on a target with preview rules", () => {
    const preview = getTarget("ayushks1ngh/black").preview;
    expect(previewProblem(worktree, PATH, undefined)).toBeUndefined();
    expect(previewProblem(worktree, "tests/missing.py", preview)).toBeUndefined();
    expect(previewProblem(worktree, PATH, preview)).toContain("`# flags: --preview`");
    writeTest("# flags: --preview\n");
    expect(previewProblem(worktree, PATH, preview)).toBeUndefined();
  });

  it("checks the real test run by default", async () => {
    const { options } = input([]);
    const outcome = await verifyReproduction({
      ...options,
      check: undefined,
      runTests: async () => failing("x = (1,)"),
    });
    expect(outcome.accepted).toBe(true);
  });
});
