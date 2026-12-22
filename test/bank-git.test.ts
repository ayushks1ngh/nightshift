import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bankWorktreePath } from "../src/bank/classify.js";
import { crossFixCheck, regressionReason } from "../src/bank/cross-fix.js";
import { findFixingCommit, fixBisectPath } from "../src/bank/fixing-commit.js";
import { rerunBank, type BankRerunInput } from "../src/bank/rerun.js";
import {
  bankFix,
  bankHead,
  bankTest,
  closeLedger,
  listBankFixes,
  listBankResults,
  listBugs,
  openLedger,
  recordBankMigration,
  startOrResumeNight,
  type Ledger,
} from "../src/ledger/index.js";
import { runNight } from "../src/night-runner.js";
import { byCodeUnit } from "../src/order.js";
import { getTarget } from "../src/target/config.js";
import { exec as realExec, type Exec } from "../src/target/exec.js";
import { baseCommit, ensureClone, fetchUpstreamHead, UPSTREAM_HEAD_REF, type Clone } from "../src/target/git.js";
import { writeHsTest } from "../src/target/hs-test.js";
import { runTests as realRunTests } from "../src/target/run-tests.js";
import { git, instantRetry, makeRepo, recordingSteps, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const ID = ["-c", "user.name=Ann", "-c", "user.email=a@x"];
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * A stand-in for the environment's python: `-c` runs the real python3 (the Locator's import check),
 * and `-m pytest <node>` writes a JUnit report for the test file named by the node. The file says
 * when it passes (`# passes-when: <word>`, a word of the checked-out `STATE`), when it fails some other
 * way (`# changes-when: <word>`), and its failure otherwise (`# fails-with: <text>`).
 */
const FAKE_PYTHON = `#!/bin/sh
if [ "$1" = "-c" ]; then exec python3 "$@"; fi
for a in "$@"; do
  case "$a" in --junitxml=*) xml="\${a#--junitxml=}";; tests/*::*) node="$a";; esac
done
file="\${node%%::*}"; name="\${node##*::}"
mod=$(echo "\${file%.py}" | tr / .)
want=$(sed -n 's/^# passes-when: //p' "$file")
changes=$(sed -n 's/^# changes-when: //p' "$file")
symptom=$(sed -n 's/^# fails-with: //p' "$file")
state=" $(sed -n "s/^STATE = '\\(.*\\)'$/\\1/p" src/black/__init__.py) "
code=1
case "$state" in *" $want "*) code=0;; esac
if [ "$code" = 1 ] && [ -n "$changes" ]; then
  case "$state" in *" $changes "*) symptom="other";; esac
fi
if [ "$code" = 0 ]; then body=''; else body="<failure message=\\"AssertionError: $symptom\\">$symptom</failure>"; fi
printf '<testsuite><testcase classname="%s" name="%s">%s</testcase></testsuite>' "$mod" "$name" "$body" > "$xml"
exit $code
`;

/** Black's cache isolation must be in every scratch worktree's `hs-test`, or one commit's cache is read by another's. */
const expectCacheIsolated = (worktree: string) => expect(readFileSync(join(worktree, "hs-test"), "utf8")).toContain('BLACK_CACHE_DIR="$cache"');

const testText = (passesWhen: string, failsWith = "wrong output", changesWhen?: string) =>
  [`# passes-when: ${passesWhen}`, `# fails-with: ${failsWith}`, ...(changesWhen === undefined ? [] : [`# changes-when: ${changesWhen}`]), "def test_bug():", "    pass", ""].join("\n");

let temp: ReturnType<typeof tempDir>;
let ledger: Ledger;
let clone: Clone;
let python: string;
let base: string;
let shas: { start: string; unrelated: string; fix1: string; change3: string };
let nightId: string;
const url = (ownerRepo: string) => join(temp.dir, "remote", ownerRepo);
const worktrees = () => join(temp.dir, "worktrees");

function commit(dir: string, state: string, subject: string): string {
  writeFileSync(join(dir, "src", "black", "__init__.py"), `STATE = '${state}'\n`);
  git(dir, ...ID, "add", ".");
  git(dir, ...ID, "commit", "--quiet", "-m", subject);
  return git(dir, "rev-parse", "HEAD");
}

function bank(bugId: string, text: string, baseSha = base): void {
  const testPath = `tests/hindsight/test_${bugId.replace(/-/g, "_")}.py`;
  bankTest(ledger, {
    target: BLACK.key,
    bugId,
    issue: Number(bugId.split("-")[1]),
    testPath,
    testId: `${testPath}::test_bug`,
    testText: text,
    sha256: sha(text),
    expectedSymptom: "wrong output",
    failureGist: "AssertionError: wrong output",
    baseSha,
    nightId: "earlier-night",
    needsPreview: false,
    source: "verifier",
  });
}

beforeEach(async () => {
  temp = tempDir("bank-git-");
  python = join(temp.dir, "python");
  writeFileSync(python, FAKE_PYTHON, { mode: 0o755 });
  // Upstream moves on after the fork was made: a commit fixes bug 1, another changes bug 3's failure.
  const upstream = makeRepo(url("psf/black"));
  const start = commit(upstream, "start", "start");
  git(temp.dir, "clone", "--quiet", "--single-branch", upstream, url("ayushks1ngh/black"));
  const unrelated = commit(upstream, "x", "unrelated");
  const fix1 = commit(upstream, "fix1", "Fix the first bug");
  shas = { start, unrelated, fix1, change3: commit(upstream, "fix1 change3", "Change the third") };
  clone = await ensureClone(BLACK, join(temp.dir, "targets"), { url, log: () => undefined });
  base = await baseCommit(clone);
  ledger = openLedger(join(temp.dir, "night.sqlite"));
  nightId = startOrResumeNight(ledger, BLACK.key, base).night.id;
  recordBankMigration(ledger, BLACK.key, 0, 0);
  bank("black-1", testText("fix1"));
  bank("black-2", testText("fix2"));
  bank("black-3", testText("never", "wrong output", "change3"));
  bank("black-4", testText("never", "ImportError: nope"));
});

afterEach(() => {
  closeLedger(ledger);
  temp.remove();
});

describe("fetchUpstreamHead", () => {
  it("fetches upstream's default branch read-only, with no credentials, into the clone only", async () => {
    const calls: string[][] = [];
    const recording: Exec = (command, args, options) => {
      calls.push([command, ...args, `GIT_CONFIG_GLOBAL=${options.env?.GIT_CONFIG_GLOBAL ?? ""}`]);
      return realExec(command, args, options);
    };
    expect(await fetchUpstreamHead(clone, { url, exec: recording })).toBe(shas.change3);
    expect(git(clone.dir, "rev-parse", UPSTREAM_HEAD_REF)).toBe(shas.change3);
    expect(calls[0]).toEqual([
      "git",
      "-c",
      "credential.helper=",
      "-c",
      "http.extraHeader=",
      "fetch",
      "--quiet",
      "--no-recurse-submodules",
      "--no-tags",
      url("psf/black"),
      `+refs/heads/main:${UPSTREAM_HEAD_REF}`,
      "GIT_CONFIG_GLOBAL=/dev/null",
    ]);
    // Nothing was written to the fork.
    expect(git(url("ayushks1ngh/black"), "rev-parse", "main")).toBe(shas.start);
  });

  it("throws a clear error when upstream cannot be read", async () => {
    await expect(fetchUpstreamHead(clone, { url: () => join(temp.dir, "nowhere"), retry: { ...instantRetry(), tries: 1 } })).rejects.toThrow(/fetch/);
  });
});

describe("findFixingCommit: the inverted bisect", () => {
  const fixInput = (bugId: string, text: string, extra: { base?: string; head?: string } = {}) => ({
    clone,
    nightId,
    bugId,
    base: extra.base ?? base,
    head: extra.head ?? shas.change3,
    testPath: `tests/hindsight/test_${bugId.replace(/-/g, "_")}.py`,
    testId: `tests/hindsight/test_${bugId.replace(/-/g, "_")}.py::test_bug`,
    testText: text,
    expectedSymptom: "wrong output",
    python,
    log: () => undefined,
    worktreesRoot: worktrees(),
  });

  it(
    "names the first commit where the banked test passes, with --term-old broken --term-new fixed, and cleans up",
    async () => {
      // A bisect worktree left behind by a killed run is cleared first.
      git(clone.dir, "worktree", "add", "--detach", fixBisectPath(worktrees(), nightId, "black-1"), base);
      const imported: (string | undefined)[] = [];
      const exec: Exec = (command, args, options) => {
        if (command === python && args[0] === "-c") {
          imported.push(args[1]);
        }
        return realExec(command, args, options);
      };
      const runTests: typeof realRunTests = (tree, ...rest) => {
        expectCacheIsolated(tree);
        return realRunTests(tree, ...rest);
      };
      const result = await findFixingCommit({ ...fixInput("black-1", testText("fix1")), exec, runTests });
      expect(imported).toEqual(["import black; print(black.__file__)"]);
      expect(result).toEqual({
        found: true,
        commit: { sha: shas.fix1, subject: "Fix the first bug", date: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
        bisectLog: expect.stringMatching(/git bisect start '--term-old' 'broken' '--term-new' 'fixed'/),
      });
      // The fixing commit itself was tested and marked fixed; git's closing summary line is worded differently between versions.
      expect((result as { bisectLog: string }).bisectLog).toContain(`# fixed: [${shas.fix1}]`);
      expect(existsSync(fixBisectPath(worktrees(), nightId, "black-1"))).toBe(false);
      expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);
    },
    60_000,
  );

  it("says it could not tell, without guessing, when the test does not fail at the banked base or the base is not in head's history", async () => {
    const passing = await findFixingCommit(fixInput("black-5", testText("start")));
    expect(passing).toEqual({ found: false, reason: expect.stringMatching(/^could not tell: at the banked base \w{12} the test does not fail with the symptom/) });
    const notAncestor = await findFixingCommit(fixInput("black-1", testText("fix1"), { base: shas.change3, head: base }));
    expect(notAncestor).toEqual({ found: false, reason: expect.stringMatching(/^could not tell: the banked base \w{12} is not in the history of upstream's head/) });
    expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("rerunBank", () => {
  const ran: string[] = [];
  const counting: typeof realRunTests = (worktree, selector, timeoutMs, exec) => {
    ran.push(String(selector).split("/").at(-1)?.split(".")[0] ?? "");
    expectCacheIsolated(worktree);
    return realRunTests(worktree, selector, timeoutMs, exec);
  };
  const rerunInput = (logs: string[], extra: Partial<BankRerunInput> = {}): BankRerunInput => ({
    ledger,
    nightId,
    config: BLACK,
    clone,
    python,
    log: (message, bugId) => logs.push(`${bugId ?? "-"} ${message}`),
    worktreesRoot: worktrees(),
    fetchHead: (c) => fetchUpstreamHead(c, { url }),
    runTests: counting,
    ...extra,
  });

  beforeEach(() => {
    ran.length = 0;
  });

  it(
    "classifies every banked test at upstream's head, bisects the fixed one, and resumes after a kill without rerunning finished tests",
    async () => {
      const logs: string[] = [];
      let lines = 0;
      // The process dies right after the first test's result is checkpointed.
      const dying = rerunInput(logs, {
        log: (message, bugId) => {
          logs.push(`${bugId ?? "-"} ${message}`);
          if (message.includes("upstream issue") && ++lines === 1) {
            throw new Error("killed");
          }
        },
      });
      await expect(rerunBank(dying)).rejects.toThrow("killed");
      expect(ran).toEqual(["test_black_1"]);
      expect(listBankResults(ledger, nightId, shas.change3 as string)).toHaveLength(1);

      ran.length = 0;
      const summary = await rerunBank(rerunInput(logs));
      // The last run is the inverted bisect checking its broken end: the banked base.
      expect(ran).toEqual(["test_black_2", "test_black_3", "test_black_4", "test_black_1"]);
      expect(summary).toEqual({
        head: shas.change3,
        counts: { still_broken: 1, fixed_upstream: 1, changed: 1, cant_tell: 1 },
        ran: 3,
        skipped: [],
      });
      expect(listBankResults(ledger, nightId, shas.change3 as string).map((r) => [r.bugId, r.status])).toEqual([
        ["black-1", "fixed_upstream"],
        ["black-2", "still_broken"],
        ["black-3", "changed"],
        ["black-4", "cant_tell"],
      ]);
      expect(bankFix(ledger, nightId, "black-1")).toMatchObject({ found: true, sha: shas.fix1, subject: "Fix the first bug", headSha: shas.change3 });
      expect(logs).toContain("black-1 bug bank: upstream issue 1 passes");
      expect(logs).toContain('black-3 bug bank: upstream issue 3 fails differently (it failed with "AssertionError: wrong output" and now fails with "AssertionError: other")');
      expect(logs.at(-1)).toBe("- bug bank: 1 still broken, 1 fixed upstream, 1 changed, 1 can't tell (of 4 banked)");
      expect(existsSync(bankWorktreePath(worktrees(), nightId, "head"))).toBe(false);
      expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(1);

      // A third start in the same night runs nothing and bisects nothing again.
      ran.length = 0;
      let bisects = 0;
      await rerunBank(rerunInput([], { findFix: async () => ({ found: false, reason: String(++bisects) }) }));
      expect(ran).toEqual([]);
      expect(bisects).toBe(0);
    },
    90_000,
  );

  it("reuses a fixing commit an earlier night found for the same test, and keeps the night's head across restarts", async () => {
    let bisects = 0;
    const findFix = async () => {
      bisects++;
      return { found: true as const, commit: { sha: "f".repeat(40), subject: "Fixed", date: "2026-12-01T00:00:00Z" }, bisectLog: "" };
    };
    await rerunBank(rerunInput([], { findFix }));
    expect(bisects).toBe(1);
    const next = startOrResumeNight(ledger, "other/target", base).night.id;
    expect(next).not.toBe(nightId);
    ledger.db.prepare("UPDATE nights SET status = 'finished' WHERE id = ?").run(nightId);
    const second = startOrResumeNight(ledger, BLACK.key, base, "second").night.id;
    const logs: string[] = [];
    await rerunBank(rerunInput(logs, { nightId: second, findFix, fetchHead: async () => shas.change3 as string }));
    expect(bisects).toBe(1);
    expect(listBankFixes(ledger, second)).toMatchObject([{ bugId: "black-1", found: true, sha: "f".repeat(40), subject: "Fixed" }]);
    expect(logs).toContain(`black-1 bug bank: fixing commit already known from night ${nightId}: ffffffffffff`);
    // The head is kept per night: a restart never fetches a moved head.
    await rerunBank(rerunInput([], { nightId: second, fetchHead: async () => "0".repeat(40) }));
    expect(bankHead(ledger, second)).toBe(shas.change3);
  });

  it("stops starting tests at its time limit, oldest-checked first, and logs what it skipped", async () => {
    let clock = 0;
    const logs: string[] = [];
    const summary = await rerunBank(
      rerunInput(logs, {
        timeLimitMs: 1000,
        now: () => clock,
        runTests: async (...args) => {
          clock += 1000;
          return counting(...args);
        },
      }),
    );
    expect(ran).toEqual(["test_black_1"]);
    expect(summary.skipped).toEqual(["black-2", "black-3", "black-4", "black-1 (bisect)"]);
    expect(logs).toContain("- bug bank: out of time (0 min); left for another night: black-2, black-3, black-4, black-1 (bisect)");
    expect(bankFix(ledger, nightId, "black-1")).toBeUndefined();
  });

  it("logs and carries on when upstream cannot be fetched, and says so when the bank is empty", async () => {
    const logs: string[] = [];
    const summary = await rerunBank(
      rerunInput(logs, {
        fetchHead: async () => {
          throw new Error("network down");
        },
      }),
    );
    expect(summary.skipped).toHaveLength(4);
    expect(logs).toEqual(["- bug bank: could not fetch psf/black main, so the bank is not rerun tonight: network down"]);
    expect(bankHead(ledger, nightId)).toBeUndefined();
    const empty = { ...BLACK, key: "nobody/black" };
    const quiet: string[] = [];
    expect(await rerunBank(rerunInput(quiet, { config: empty }))).toMatchObject({ ran: 0, skipped: [] });
    expect(quiet.at(-1)).toBe("- bug bank: empty; nothing to rerun");
  });
});

describe("crossFixCheck", () => {
  it(
    "counts a banked test the fix makes pass as also fixed, and one it breaks as a regression, with the base results checkpointed",
    async () => {
      // Bug 5's test passes without the fix: the fix must not break it.
      bank("black-5", testText("start"));
      bank("black-9", testText("fix2"));
      const worktree = join(temp.dir, "fixed");
      git(clone.dir, "worktree", "add", "--quiet", "--detach", worktree, base);
      writeFileSync(join(worktree, "src", "black", "__init__.py"), "STATE = 'fix2'\n");
      // A bug's worktree always has its `hs-test`: the steps write it before any step runs.
      await writeHsTest(worktree, python);
      const ran: string[] = [];
      const logs: string[] = [];
      const check = () =>
        crossFixCheck({
          ledger,
          nightId,
          config: BLACK,
          clone,
          bugId: "black-9",
          worktree,
          base,
          python,
          log: (message) => logs.push(message),
          worktreesRoot: worktrees(),
          runTests: (tree, selector, ms, exec) => {
            ran.push(`${tree === worktree ? "fixed" : "base"}:${String(selector).split("/").at(-1)?.split(".")[0]}`);
            if (tree !== worktree) {
              expectCacheIsolated(tree);
            }
            return realRunTests(tree, selector, ms, exec);
          },
        });
      const result = await check();
      expect(result).toEqual({
        alsoFixes: [{ bugId: "black-2", issue: 2 }],
        regressions: [{ bugId: "black-5", issue: 5, reason: 'fails with "AssertionError: wrong output"' }],
        unchecked: [],
      });
      expect(regressionReason(result.regressions)).toBe('the fix breaks 1 banked test(s) that pass without it: upstream issue 5 (fails with "AssertionError: wrong output")');
      expect(logs).toContain("cross-fix: also fixes upstream issue 2: its banked test fails without this fix and passes with it");
      expect(ran.filter((r) => r.startsWith("base:"))).toHaveLength(5);
      // Bug 4 could not tell at the base, so it is not run with the fix; bug 9 is the fix's own bug.
      expect(ran.filter((r) => r.startsWith("fixed:")).sort(byCodeUnit)).toEqual(["fixed:test_black_1", "fixed:test_black_2", "fixed:test_black_3", "fixed:test_black_5"]);
      expect(readFileSync(join(worktree, "src", "black", "__init__.py"), "utf8")).toBe("STATE = 'fix2'\n");
      expect(existsSync(join(worktree, "tests", "hindsight", "test_black_2.py"))).toBe(false);

      // The base results are reused by the next check in the same night.
      ran.length = 0;
      await check();
      expect(ran.filter((r) => r.startsWith("base:"))).toEqual([]);
      expect(git(clone.dir, "worktree", "list").split("\n")).toHaveLength(2);
    },
    60_000,
  );

  it("does nothing without other banked tests, and leaves tests unchecked past its time limit", async () => {
    const lone = { ...BLACK, key: "nobody/black" };
    const base0 = { ledger, nightId, clone, bugId: "black-1", worktree: temp.dir, base, python, log: () => undefined, worktreesRoot: worktrees() };
    expect(await crossFixCheck({ ...base0, config: lone })).toEqual({ alsoFixes: [], regressions: [], unchecked: [] });
    const logs: string[] = [];
    const late = await crossFixCheck({ ...base0, config: BLACK, timeLimitMs: -1, log: (m) => logs.push(m) });
    expect(late.unchecked).toEqual(["black-2", "black-3", "black-4"]);
    expect(logs).toEqual(["cross-fix: out of time; not checked: black-2, black-3, black-4"]);
  });
});

describe("the night runner's bank hook", () => {
  it("runs before new bugs are queued, and a failing bank never stops the night", async () => {
    const ledgerPath = join(temp.dir, "hook.sqlite");
    const seen: number[] = [];
    const summary = await runNight({
      target: BLACK.key,
      baseSha: base,
      bugs: [{ id: "black-7", title: "t" }],
      steps: recordingSteps().steps,
      ledgerPath,
      journalPath: join(temp.dir, "hook.journal.sqlite"),
      log: { runsDir: join(temp.dir, "runs"), write: () => undefined },
      bank: async ({ ledger: hookLedger, nightId: id }) => {
        seen.push(listBugs(hookLedger, id).length);
        throw new Error("no python");
      },
    });
    expect(seen).toEqual([0]);
    expect(summary.states).toEqual({ "black-7": "pr_open" });
    const log = readFileSync(join(temp.dir, "runs", summary.nightId, "night-shift.log"), "utf8");
    expect(log).toContain("bug bank: the rerun failed, going on with the night: no python");
  });
});
