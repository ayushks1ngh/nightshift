import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyRun, describeVerdict, failureGist, runBankedTest } from "../src/bank/classify.js";
import { migrateBank } from "../src/bank/migrate.js";
import { oldestCheckedFirst } from "../src/bank/rerun.js";
import {
  bankEntry,
  bankMigrated,
  bankTest,
  closeLedger,
  enqueueBugs,
  freezeTest,
  keepBankHead,
  lastChecked,
  listBank,
  openLedger,
  recordBankResult,
  setNote,
  startOrResumeNight,
  type BankEntry,
  type BankInput,
  type Ledger,
} from "../src/ledger/index.js";
import { getTarget } from "../src/target/config.js";
import type { Exec } from "../src/target/exec.js";
import type { Clone } from "../src/target/git.js";
import type { TestCase } from "../src/target/junit.js";
import type { TestRun } from "../src/target/run-tests.js";
import { git, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clock: number;

beforeEach(() => {
  temp = tempDir("bank-");
  clock = Date.parse("2026-12-22T21:00:00.000Z");
  ledger = openLedger(join(temp.dir, "night.sqlite"), { now: () => new Date(clock) });
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

const input = (bugId: string, extra: Partial<BankInput> = {}): BankInput => {
  const testPath = `tests/hindsight/test_${bugId.replace(/-/g, "_")}.py`;
  const testText = `def test_bug():\n    assert False  # ${bugId}\n`;
  return {
    target: BLACK.key,
    bugId,
    issue: Number(bugId.split("-")[1]),
    testPath,
    testId: `${testPath}::test_bug`,
    testText,
    sha256: sha(testText),
    expectedSymptom: "wrong output",
    failureGist: "AssertionError: wrong output",
    baseSha: "b".repeat(40),
    nightId: "n1",
    needsPreview: false,
    source: "verifier",
    ...extra,
  };
};

describe("the bank's storage", () => {
  it("keeps every field, refreshes a bug verified again instead of duplicating it, and is append-only", () => {
    expect(bankTest(ledger, input("black-1"))).toBe("added");
    expect(bankTest(ledger, input("black-1"))).toBe("unchanged");
    expect(bankTest(ledger, input("black-2"))).toBe("added");
    clock += 60_000;
    const newer = input("black-1", { nightId: "n2", baseSha: "c".repeat(40), testText: "def test_bug():\n    assert 1 == 2\n", sha256: sha("x") });
    expect(bankTest(ledger, newer)).toBe("refreshed");

    const bank = listBank(ledger, BLACK.key);
    expect(bank.map((e) => [e.bugId, e.nightId])).toEqual([
      ["black-1", "n2"],
      ["black-2", "n1"],
    ]);
    expect(bank[0]).toMatchObject({
      issue: 1,
      testPath: "tests/hindsight/test_black_1.py",
      testId: "tests/hindsight/test_black_1.py::test_bug",
      testText: "def test_bug():\n    assert 1 == 2\n",
      sha256: sha("x"),
      failureGist: "AssertionError: wrong output",
      baseSha: "c".repeat(40),
      needsPreview: false,
      source: "verifier",
      at: "2026-12-22T21:01:00.000Z",
    });
    expect(listBank(ledger, "someone/else")).toEqual([]);
    expect(bankEntry(ledger, BLACK.key, "black-9")).toBeUndefined();
    expect(() => ledger.db.exec("UPDATE test_bank SET issue = 3")).toThrow(/append-only/);
    expect(() => ledger.db.exec("DELETE FROM test_bank")).toThrow(/append-only/);
  });

  it("keeps the night's upstream head once, and each result once per night, bug and commit", () => {
    const { night } = startOrResumeNight(ledger, BLACK.key, "a".repeat(40));
    bankTest(ledger, input("black-1"));
    const entry = bankEntry(ledger, BLACK.key, "black-1") as BankEntry;
    expect(keepBankHead(ledger, night.id, BLACK.key, "h1")).toBe("h1");
    expect(keepBankHead(ledger, night.id, BLACK.key, "h2")).toBe("h1");
    const first = recordBankResult(ledger, BLACK.key, { nightId: night.id, bugId: "black-1", bankId: entry.id, commitSha: "h1", status: "still_broken", gist: "g" });
    const again = recordBankResult(ledger, BLACK.key, { nightId: night.id, bugId: "black-1", bankId: entry.id, commitSha: "h1", status: "fixed_upstream" });
    expect(again).toEqual(first);
    expect(lastChecked(ledger, BLACK.key)).toEqual(new Map([["black-1", "2026-12-22T21:00:00.000Z"]]));
    expect(() => ledger.db.exec("UPDATE bank_results SET status = 'changed'")).toThrow(/append-only/);
  });

  it("reruns the bugs never checked first, then the longest unchecked", () => {
    const entries = ["black-1", "black-2", "black-3"].map((id, i) => ({ ...input(id), id: i + 1, at: "" }));
    const checked = new Map([
      ["black-1", "2026-12-21T00:00:00Z"],
      ["black-3", "2026-12-20T00:00:00Z"],
    ]);
    expect(oldestCheckedFirst(entries, checked).map((e) => e.bugId)).toEqual(["black-2", "black-3", "black-1"]);
  });
});

describe("migrateBank", () => {
  const worktrees = () => join(temp.dir, "worktrees");
  let clone: Clone;

  beforeEach(() => {
    const dir = join(temp.dir, "clone");
    mkdirSync(dir);
    git(dir, "init", "--quiet", "--initial-branch=main");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "--allow-empty", "-m", "first");
    clone = { dir, config: BLACK };
  });

  /** A finished night's bug with a frozen test and a reproduction note. */
  function frozen(nightId: string, bugId: string, text: string, extra: { failure?: string; area?: string; note?: boolean } = {}): string {
    const testPath = `tests/hindsight/test_${bugId.replace(/-/g, "_")}.py`;
    enqueueBugs(ledger, nightId, [{ id: bugId, title: bugId }]);
    freezeTest(ledger, nightId, bugId, testPath, sha(text));
    if (extra.note !== false) {
      setNote(ledger, nightId, bugId, "repro", { testPath, testId: `${testPath}::test_bug`, expectedSymptom: "wrong  output", ...(extra.failure === undefined ? {} : { failure: extra.failure }) });
    }
    if (extra.area !== undefined) {
      setNote(ledger, nightId, bugId, "triage", { kind: "bug", reason: "r", area: extra.area });
    }
    return testPath;
  }

  it("banks every frozen test it can still find with its sha256, skips and logs the rest, and runs once", async () => {
    const { night } = startOrResumeNight(ledger, BLACK.key, "a".repeat(40));
    // In the bug's worktree.
    const one = frozen(night.id, "black-1", "def test_bug():\n    assert 1\n", { failure: "\nAssertionError: wrong output\nmore", area: "style" });
    mkdirSync(join(worktrees(), night.id, "black-1", "tests", "hindsight"), { recursive: true });
    writeFileSync(join(worktrees(), night.id, "black-1", one), "def test_bug():\n    assert 1\n");
    // On its branch in the clone (the worktree is gone).
    const two = frozen(night.id, "black-2", "def test_bug():\n    assert 2\n");
    mkdirSync(join(clone.dir, "tests", "hindsight"), { recursive: true });
    git(clone.dir, "checkout", "--quiet", "-b", `hindsight/${night.id}/black-2`);
    writeFileSync(join(clone.dir, two), "def test_bug():\n    assert 2\n");
    git(clone.dir, "add", ".");
    git(clone.dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "test");
    git(clone.dir, "checkout", "--quiet", "main");
    // A worktree file that was edited since it was frozen, and nothing else: not found.
    const three = frozen(night.id, "black-3", "def test_bug():\n    assert 3\n");
    mkdirSync(join(worktrees(), night.id, "black-3", "tests", "hindsight"), { recursive: true });
    writeFileSync(join(worktrees(), night.id, "black-3", three), "def test_bug():\n    assert 'edited'\n");
    // No reproduction note.
    frozen(night.id, "black-4", "x", { note: false });
    // A backtest night's bugs are not the target's.
    const backtest = startOrResumeNight(ledger, `backtest:${BLACK.key}`, "a".repeat(40)).night;
    frozen(backtest.id, "black-5", "y");

    const logs: string[] = [];
    const log = (message: string, bugId?: string) => logs.push(`${bugId ?? "-"} ${message}`);
    expect(await migrateBank({ ledger, target: BLACK.key, clone, log, worktreesRoot: worktrees() })).toEqual({ added: 2, skipped: 2 });
    const bank = listBank(ledger, BLACK.key);
    expect(bank.map((e) => [e.bugId, e.source, e.failureGist, e.needsPreview, e.baseSha])).toEqual([
      ["black-1", "migration", "AssertionError: wrong output", true, "a".repeat(40)],
      ["black-2", "migration", "wrong output", false, "a".repeat(40)],
    ]);
    expect(bank[1]?.testText).toBe("def test_bug():\n    assert 2\n");
    expect(logs).toContain(`black-3 bug bank: not banked from night ${night.id}: the frozen test ${three} (sha256 ${sha("def test_bug():\n    assert 3\n").slice(0, 12)}) can no longer be found`);
    expect(logs).toContain(`black-4 bug bank: not banked from night ${night.id}: no reproduction note`);
    expect(logs.at(-1)).toBe("- bug bank: filled from earlier nights: 2 bug(s) banked, 2 skipped");
    expect(bankMigrated(ledger, BLACK.key)).toBe(true);

    expect(await migrateBank({ ledger, target: BLACK.key, clone, log, worktreesRoot: worktrees() })).toBeUndefined();
    expect(listBank(ledger, BLACK.key)).toHaveLength(2);
  });
});

function run(status: TestRun["status"], tests: Partial<TestCase>[] = [], extra: Partial<TestRun> = {}): TestRun {
  const full = tests.map((t) => ({ id: "tests.hindsight.test_black_1::test_bug", outcome: "failed" as const, message: "", text: "", ...t }));
  return { status, tests: full, counts: { total: full.length, passed: 0, failed: 0, error: 0, skipped: 0 }, durationMs: 1, output: "", ...extra };
}

describe("classifyRun", () => {
  const entry = { testId: "tests/hindsight/test_black_1.py::test_bug", testPath: "tests/hindsight/test_black_1.py", failureGist: "AssertionError: wrong output" };

  it.each<[string, TestRun, string, RegExp | undefined]>([
    ["passes", run("pass", [{ outcome: "passed" }]), "fixed_upstream", undefined],
    ["fails with the same gist", run("fail", [{ message: "AssertionError: wrong   output", text: "long report" }]), "still_broken", undefined],
    ["fails differently", run("fail", [{ message: "AssertionError: other", text: "x" }]), "changed", /it failed with "AssertionError: wrong output" and now fails with "AssertionError: other"/],
    ["cannot run", run("cannot_run", [], { reason: "pytest exited 3", output: "INTERNALERROR> ValueError: boom" }), "cant_tell", /could not run: pytest exited 3; output: INTERNALERROR> ValueError: boom/],
    ["times out", run("cannot_run", [], { reason: "timed out after 300 s" }), "cant_tell", /timed out after 300 s$/],
    ["is not in the report", run("fail", []), "cant_tell", /not in the test report/],
    ["is skipped", run("pass", [{ outcome: "skipped", message: "needs py3.13" }]), "cant_tell", /skipped: needs py3.13/],
    ["fails with a setup error", run("fail", [{ outcome: "error", message: "ImportError: cannot import name 'x'" }]), "cant_tell", /ImportError/],
  ])("when the test %s", (_, testRun, status, reason) => {
    const verdict = classifyRun(testRun, entry);
    expect(verdict.status).toBe(status);
    if (reason !== undefined) {
      expect(verdict.reason).toMatch(reason);
    }
  });

  it("keeps a short gist and says each verdict in a line", () => {
    expect(failureGist("\n  AssertionError:   a\nb")).toBe("AssertionError: a");
    expect(failureGist("x".repeat(400))).toHaveLength(300);
    expect(describeVerdict({ status: "still_broken", gist: "AssertionError: a" })).toBe("still broken (AssertionError: a)");
    expect(describeVerdict({ status: "fixed_upstream" })).toBe("passes");
    expect(describeVerdict({ status: "cant_tell", reason: "timed out" })).toBe("can't tell (timed out)");
    expect(describeVerdict({ status: "changed", gist: "" })).toBe("fails differently");
  });
});

describe("runBankedTest", () => {
  const worktree = () => join(temp.dir, "tree");
  const entry = (extra: Partial<BankInput> = {}): BankEntry => ({ ...input("black-1", extra), id: 1, at: "" });
  // The import check of the Locator: `import black` must load the tree's own code.
  const importsTree: Exec = async (_command, _args, options) => ({ code: 0, stdout: `${options.cwd}/src/black/__init__.py\n`, stderr: "", timedOut: false });

  beforeEach(() => mkdirSync(worktree(), { recursive: true }));

  it("writes the test, runs its node id with the Verifier's time limit, classifies it, and removes it", async () => {
    const calls: [string, number][] = [];
    const verdict = await runBankedTest(worktree(), entry(), {
      python: "py",
      importName: "black",
      exec: importsTree,
      runTests: async (tree, selector, timeoutMs) => {
        expect(readFileSync(join(tree, "tests/hindsight/test_black_1.py"), "utf8")).toContain("assert False");
        calls.push([selector as string, timeoutMs]);
        return run("fail", [{ message: "AssertionError: wrong output" }]);
      },
    });
    expect(verdict).toEqual({ status: "still_broken", gist: "AssertionError: wrong output" });
    expect(calls).toEqual([["tests/hindsight/test_black_1.py::test_bug", 300_000]]);
    expect(existsSync(join(worktree(), "tests/hindsight/test_black_1.py"))).toBe(false);
  });

  it("can't tell when black does not load from the tree, when the run throws, when the path exists, or when a style test lost preview", async () => {
    const never = async (): Promise<TestRun> => {
      throw new Error("must not run");
    };
    const elsewhere: Exec = async () => ({ code: 0, stdout: "/usr/lib/black/__init__.py\n", stderr: "", timedOut: false });
    expect(await runBankedTest(worktree(), entry(), { python: "py", importName: "black", exec: elsewhere, runTests: never })).toEqual({
      status: "cant_tell",
      reason: "`import black` loaded /usr/lib/black/__init__.py, not this commit's code",
    });
    expect((await runBankedTest(worktree(), entry(), { python: "py", importName: "black", exec: importsTree, runTests: never })).reason).toBe("the run failed: must not run");
    expect((await runBankedTest(worktree(), entry({ needsPreview: true }), { python: "py", preview: BLACK.preview, exec: importsTree, runTests: never })).reason).toMatch(
      /must turn preview on/,
    );
    mkdirSync(join(worktree(), "tests", "hindsight"), { recursive: true });
    writeFileSync(join(worktree(), "tests/hindsight/test_black_1.py"), "mine\n");
    expect((await runBankedTest(worktree(), entry(), { python: "py", importName: "black", exec: importsTree, runTests: never })).reason).toMatch(/already exists/);
    expect(readFileSync(join(worktree(), "tests/hindsight/test_black_1.py"), "utf8")).toBe("mine\n");
  });

  it("checks the import of the target's own package, and makes no import check for a target that names none", async () => {
    const imported: string[] = [];
    const exec: Exec = async (_command, args, options) => {
      imported.push(args[1] as string);
      return { code: 0, stdout: `${options.cwd}/src/packaging/__init__.py\n`, stderr: "", timedOut: false };
    };
    const runTests = async () => run("pass", [{ outcome: "passed" }]);
    expect(await runBankedTest(worktree(), entry(), { python: "py", importName: "packaging", exec, runTests })).toEqual({ status: "fixed_upstream" });
    expect(imported).toEqual(["import packaging; print(packaging.__file__)"]);
    expect(await runBankedTest(worktree(), entry(), { python: "py", exec, runTests })).toEqual({ status: "fixed_upstream" });
    expect(imported).toHaveLength(1);
  });
});
