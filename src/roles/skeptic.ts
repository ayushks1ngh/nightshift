import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TargetConfig } from "../target/config.js";
import { isNode } from "../target/junit.js";
import type { TestRun } from "../target/run-tests.js";
import { setupProblem } from "./verifier.js";

/** The most test functions the Skeptic may write. */
export const MAX_SKEPTIC_TESTS = 5;
/** How long an intent may be in the PR and the report. */
const MAX_INTENT = 200;

/** What the Skeptic (Tirion) answers: one entry per test function it wrote. */
export interface SkepticAnswer {
  tests: { testId: string; intent: string }[];
}

/** `tests/hindsight/skeptic_black_1234.py` for bug `black-1234`. */
export function skepticTestPath(config: TargetConfig, bugId: string): string {
  return `${config.reproDir}/skeptic_${bugId.replace(/-/g, "_")}.py`;
}

/**
 * Arguments that run the full suite with the Skeptic's file in it. Its name does not match pytest's
 * `test_*.py`, and pytest 9 drops a file given beside the folder that holds it, so it is named as a pattern.
 */
export const suiteWith = (testDir: string, path: string): string[] => [testDir, "-o", `python_files=test_*.py *_test.py ${path.split("/").at(-1)}`];

/** What one Skeptic test showed on one tree. */
export type Side = { status: "pass" } | { status: "fail"; gist: string } | { status: "error"; reason: string };

/** What code decided a Skeptic test means. */
export type SkepticOutcome = "extra_proof" | "gap" | "regression" | "not_informative";

export interface SkepticTest {
  testId: string;
  intent: string;
  base?: Side;
  fixed?: Side;
  outcome?: SkepticOutcome;
}

/**
 * The `skeptic` note: how far the challenge step got, so a restart goes on where it was. With
 * `skipped` or `rejected`, no test counts.
 */
export interface SkepticNote {
  path: string;
  /** The fix the Skeptic challenged; a second fix replaces the `fix` note, never this. */
  fixCommit?: string;
  /** Why the step did not run the Skeptic (`--no-skeptic`). */
  skipped?: string;
  /** Why the Skeptic's answer was not used; the fix is not affected. */
  rejected?: string;
  /** The Skeptic's file as it answered, every test in it. */
  text?: string;
  tests: SkepticTest[];
  /** Set when a regression sent the fix back to the Fixer; that happens once. */
  sentBack?: boolean;
  /** Set once the Fixer's second fix was judged; until then a restart goes on with that round. */
  refixed?: boolean;
  /** The kept file's sha256, once the kept tests are committed; a later fix must leave it as it is. */
  keptSha?: string;
  done?: boolean;
}

/** The test functions of a Skeptic file, and the lines before the first one (imports and comments). */
export interface TestFile {
  header: string[];
  tests: { name: string; lines: string[] }[];
}

const DEF = /^def (test_\w+)\s*\(/;
// A `;` could hide a second statement behind an import.
const IMPORT = /^(import|from)\s[^;]*$/;

/**
 * For each line, whether it starts a logical line outside brackets and strings. A light scan, enough
 * to tell a top-level statement from the inside of a triple-quoted string or a call spanning lines.
 */
export function logicalStarts(lines: readonly string[]): boolean[] {
  let depth = 0;
  let quote: string | undefined;
  let continued = false;
  return lines.map((line) => {
    const starts = depth === 0 && quote === undefined && !continued;
    let i = 0;
    while (i < line.length) {
      if (quote !== undefined) {
        if (line[i] === "\\") {
          i += 2;
        } else if (line.startsWith(quote, i)) {
          i += quote.length;
          quote = undefined;
        } else {
          i++;
        }
        continue;
      }
      const ch = line.charAt(i);
      if (ch === "#") {
        break;
      }
      const triple = line.slice(i, i + 3);
      if (triple === '"""' || triple === "'''") {
        quote = triple;
        i += 3;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if ("([{".includes(ch)) {
        depth++;
      } else if (")]}".includes(ch)) {
        depth = Math.max(0, depth - 1);
      }
      i++;
    }
    // A one-quote string ends with its line.
    if (quote === '"' || quote === "'") {
      quote = undefined;
    }
    continued = quote === undefined && line.endsWith("\\");
    return starts;
  });
}

/**
 * Reads a Skeptic file by code: only imports and comments before the first test, then only test
 * functions (`def test_...`), at least one and at most `MAX_SKEPTIC_TESTS`, each name once. No
 * decorators: a parametrized test would be many tests under one name. Returns why not, as a string,
 * when the file breaks a rule.
 */
export function parseTestFile(text: string): TestFile | string {
  const lines = text.split("\n");
  const starts = logicalStarts(lines);
  const file: TestFile = { header: [], tests: [] };
  for (const [i, line] of lines.entries()) {
    const current = file.tests.at(-1);
    const def = starts[i] === true ? DEF.exec(line) : null;
    if (def !== null) {
      file.tests.push({ name: def[1] as string, lines: [line] });
      continue;
    }
    // Blank lines, comments and the rest of a statement go with what they follow, as does a test's body.
    const loose = starts[i] !== true || line.trim() === "" || line.trimStart().startsWith("#");
    const allowed = loose || (current === undefined ? IMPORT.test(line) : /^\s/.test(line));
    if (!allowed) {
      return `line ${i + 1}: only imports at the top and test functions may be in the file, not \`${line.slice(0, 60)}\``;
    }
    (current?.lines ?? file.header).push(line);
  }
  if (file.tests.length === 0) {
    return "the file has no test function";
  }
  if (file.tests.length > MAX_SKEPTIC_TESTS) {
    return `the file has ${file.tests.length} test functions; at most ${MAX_SKEPTIC_TESTS} are allowed`;
  }
  const names = file.tests.map((t) => t.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  return twice === undefined ? file : `the test function ${twice} is defined twice`;
}

/** The file with only the named tests, its header kept. */
export function keepOnly(file: TestFile, names: ReadonlySet<string>): string {
  const kept = file.tests.filter((t) => names.has(t.name)).flatMap((t) => t.lines);
  const text = [...file.header, ...kept].join("\n");
  return text.endsWith("\n") ? text : `${text}\n`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** An intent as one short line. */
export function shortIntent(intent: string): string {
  const line = oneLine(intent);
  return line.length > MAX_INTENT ? `${line.slice(0, MAX_INTENT - 3)}...` : line;
}

/**
 * Checks the answer against the file: every test function is listed once, by its node id
 * `<path>::<name>`, and nothing else is. Returns the tests to judge, or why the answer is unusable.
 */
export function answerTests(answer: SkepticAnswer, file: TestFile, path: string): SkepticTest[] | string {
  if (answer.tests.length === 0 || answer.tests.length > MAX_SKEPTIC_TESTS) {
    return `the answer lists ${answer.tests.length} tests; it must list 1 to ${MAX_SKEPTIC_TESTS}`;
  }
  const defined = new Set(file.tests.map((t) => `${path}::${t.name}`));
  const listed = answer.tests.map((t) => t.testId);
  const unknown = listed.find((id) => !defined.has(id));
  if (unknown !== undefined) {
    return `the answer names ${unknown}, which is not a test function in ${path}`;
  }
  if (new Set(listed).size !== listed.length || listed.length !== defined.size) {
    return `the answer must list every test function in ${path} exactly once`;
  }
  return answer.tests.map((t) => ({ testId: t.testId, intent: shortIntent(t.intent) }));
}

/** What one run says about one Skeptic test, by code; a setup error is not a failure. */
export function sideOf(run: TestRun, testId: string, path: string): Side {
  if (run.status === "cannot_run") {
    return { status: "error", reason: `the tests could not run: ${run.reason ?? "unknown reason"}` };
  }
  const test = run.tests.find((t) => isNode(t, testId));
  if (test === undefined) {
    return { status: "error", reason: "the test did not run" };
  }
  if (test.outcome === "passed") {
    return { status: "pass" };
  }
  if (test.outcome !== "failed") {
    return { status: "error", reason: `the test ended as ${test.outcome}: ${oneLine(test.message).slice(0, 200)}` };
  }
  const failure = `${test.message}\n${test.text}`;
  const problem = setupProblem(failure, path);
  return problem === undefined ? { status: "fail", gist: oneLine(test.message).slice(0, 300) } : { status: "error", reason: problem };
}

/** The four outcomes: only a clean pass or fail on both trees tells anything. */
export function outcomeOf(base: Side, fixed: Side): SkepticOutcome {
  if (base.status === "error" || fixed.status === "error") {
    return "not_informative";
  }
  if (base.status === "pass") {
    return fixed.status === "pass" ? "not_informative" : "regression";
  }
  return fixed.status === "pass" ? "extra_proof" : "gap";
}

/** Judges each test from its result on the base tree and a run on the fixed tree. */
export function judge(tests: readonly SkepticTest[], base: readonly Side[], fixed: TestRun, path: string): SkepticTest[] {
  return tests.map((test, i) => {
    const before = base[i] ?? { status: "error", reason: "no result on the base tree" };
    const after = sideOf(fixed, test.testId, path);
    return { ...test, base: before, fixed: after, outcome: outcomeOf(before, after) };
  });
}

const count = (n: number, word: string, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;

/** The tests with an outcome, counted. */
export function tally(note: SkepticNote): { tests: number; extraProof: number; gaps: number; regressions: number } {
  const of = (outcome: SkepticOutcome) => note.tests.filter((t) => t.outcome === outcome).length;
  return { tests: note.tests.length, extraProof: of("extra_proof"), gaps: of("gap"), regressions: of("regression") };
}

/** `Skeptic: 3 tests: 1 extra proof, 1 gap, 0 regressions`, or why the Skeptic did not count. */
export function skepticLine(note: SkepticNote | undefined): string {
  if (note === undefined) {
    return "Skeptic: did not run for this bug";
  }
  if (note.skipped !== undefined) {
    return `Skeptic: skipped (${note.skipped})`;
  }
  if (note.rejected !== undefined) {
    return `Skeptic: answer rejected, no tests used (${oneLine(note.rejected)})`;
  }
  const t = tally(note);
  const back = note.sentBack === true ? "; sent the fix back to the Fixer once" : "";
  return `Skeptic: ${count(t.tests, "test")}: ${t.extraProof} extra proof, ${count(t.gaps, "gap")}, ${count(t.regressions, "regression")}${back}`;
}

/** The intents of the tests that fail with and without the fix: open questions for the reviewer. */
export const gapIntents = (note: SkepticNote | undefined): string[] =>
  note === undefined || note.rejected !== undefined ? [] : note.tests.filter((t) => t.outcome === "gap").map((t) => t.intent);

/** The kept tests: those that fail on the base and pass with the fix. */
export const keptTests = (note: SkepticNote | undefined): SkepticTest[] =>
  note === undefined || note.rejected !== undefined ? [] : note.tests.filter((t) => t.outcome === "extra_proof");

/** Writes the Skeptic's file with only `names` in `worktree`. */
export function writeKept(worktree: string, path: string, text: string, names: ReadonlySet<string>): void {
  const file = parseTestFile(text);
  if (typeof file === "string") {
    throw new Error(`the Skeptic's file no longer parses: ${file}`);
  }
  writeFileSync(join(worktree, path), keepOnly(file, names));
}

/** The test names of node ids. */
export const namesOf = (tests: readonly SkepticTest[]) => new Set(tests.map((t) => t.testId.split("::").at(-1) as string));

/** The Skeptic's file text in the worktree. */
export const readSkepticFile = (worktree: string, path: string) => readFileSync(join(worktree, path), "utf8");
