/** Who a lesson is for: the role whose work the code rejected. */
export const CREW_ROLES = ["triage", "reproducer", "fixer", "skeptic"] as const;
export type CrewRole = (typeof CREW_ROLES)[number];

/**
 * What code proved when it rejected some work. It holds facts, never a sentence: `lessonText` turns it
 * into words from a fixed template, so no text from a bug report or a model can become a lesson.
 */
export type Lesson =
  | { kind: "setup_error"; error: string }
  | { kind: "missing_fixture" }
  | { kind: "cannot_run" }
  | { kind: "not_reproduced" }
  | { kind: "wrong_symptom" }
  | { kind: "extra_files" }
  | { kind: "no_preview" }
  | { kind: "frozen_test_changed" }
  | { kind: "skeptic_tests_changed" }
  | { kind: "outside_src"; /** Must exist in the target at the base commit. */ path?: string }
  | { kind: "no_change" }
  | { kind: "frozen_test_fails"; error?: string }
  | { kind: "skeptic_tests_fail" }
  | { kind: "suite_cannot_run" }
  | { kind: "new_failures"; count: number }
  | { kind: "fewer_passed"; count: number }
  | { kind: "stable_output" }
  | { kind: "regression_scope" }
  | { kind: "banked_tests"; count: number }
  | { kind: "sonar_rule"; rule: string; /** SonarQube's own name for the rule. */ name?: string }
  | { kind: "gate_condition"; metric: string }
  | { kind: "skeptic_regression"; /** Must exist in the target at the base commit. */ paths: readonly string[]; error?: string }
  | { kind: "skeptic_other_files" }
  | { kind: "skeptic_file_shape" };

/** The longest a lesson may be. */
export const MAX_LESSON = 160;
const MAX_PATH = 60;
const MAX_RULE_NAME = 90;

/** Python's own exceptions. Any other class name could have been made up by a report or a model. */
const PYTHON_ERRORS: ReadonlySet<string> = new Set([
  "ArithmeticError", "AssertionError", "AttributeError", "DeprecationWarning", "EOFError", "FileExistsError", "FileNotFoundError", "ImportError",
  "IndentationError", "IndexError", "KeyError", "LookupError", "MemoryError", "ModuleNotFoundError", "NameError", "NotImplementedError", "OSError",
  "OverflowError", "PermissionError", "RecursionError", "RuntimeError", "StopIteration", "SyntaxError", "SystemExit", "TabError", "TimeoutError",
  "TypeError", "UnboundLocalError", "UnicodeDecodeError", "UnicodeEncodeError", "UnicodeError", "ValueError", "ZeroDivisionError",
]);

/** The built-in Python exception a failure message starts with, if it is one. */
export function errorClassOf(message: string): string | undefined {
  const name = /^\s*(\w+)\b/.exec(message)?.[1];
  return name !== undefined && PYTHON_ERRORS.has(name) ? name : undefined;
}

const inBrackets = (error: string | undefined) => (error !== undefined && PYTHON_ERRORS.has(error) ? ` (${error})` : "");
const safePath = (path: string) => path.length <= MAX_PATH && /^[\w.][\w./-]*$/.test(path);
const safeCount = (n: number) => (Number.isSafeInteger(n) && n > 0 ? String(n) : "some");

function sonarRule(rule: string, name: string | undefined): string | undefined {
  if (!/^[a-z][\w-]{0,30}:[\w-]{1,40}$/i.test(rule)) {
    return undefined;
  }
  const words = (name ?? "")
    .replace(/\s/g, " ")
    .replace(/[^\w .,'"()/-]/g, "")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, MAX_RULE_NAME)
    .trim();
  return words === "" ? rule : `${rule}: ${words}`;
}

/** The words after `AVOID: `, or undefined when a value the template needs is not safe. */
function advice(lesson: Lesson): string | undefined {
  switch (lesson.kind) {
    case "setup_error":
      return PYTHON_ERRORS.has(lesson.error) ? `tests that fail with ${lesson.error} (setup), not the reported behaviour` : undefined;
    case "missing_fixture":
      return "tests that use a pytest fixture the project does not have";
    case "cannot_run":
      return "tests that pytest cannot run, or that end in an error instead of a failure";
    case "not_reproduced":
      return "reproduction tests that pass on the current code";
    case "wrong_symptom":
      return "an expectedSymptom that is not in the test's failure output";
    case "extra_files":
      return "changing any file but the one new reproduction test";
    case "no_preview":
      return "tests for style bugs that do not turn preview on";
    case "frozen_test_changed":
      return "changing or deleting the frozen reproduction test";
    case "skeptic_tests_changed":
      return "changing or deleting the Skeptic's tests";
    case "outside_src":
      return lesson.path !== undefined && safePath(lesson.path)
        ? `changing ${lesson.path} in a fix; only src/ may change`
        : "adding files outside src/ in a fix";
    case "no_change":
      return "ending a fix round with no change to the code under src/";
    case "frozen_test_fails":
      return `fixes that leave the frozen test failing${inBrackets(lesson.error)}`;
    case "skeptic_tests_fail":
      return "fixes that fail the Skeptic's kept tests";
    case "suite_cannot_run":
      return "fixes after which the full suite cannot run";
    case "new_failures":
      return `fixes that change the suite's results (${safeCount(lesson.count)} new failures)`;
    case "fewer_passed":
      return `fixes that change the suite's results (${safeCount(lesson.count)} fewer passing)`;
    case "stable_output":
      return "changing stable output; put style changes behind a Preview feature";
    case "regression_scope":
      return "regression fixes that change stable output beyond the frozen test's input";
    case "banked_tests":
      return `fixes that break the reproduction tests of other bugs (${safeCount(lesson.count)} broken)`;
    case "sonar_rule":
      return sonarRule(lesson.rule, lesson.name);
    case "gate_condition":
      return /^[a-z_]{1,60}$/.test(lesson.metric) ? `new code that fails the SonarQube condition ${lesson.metric}` : undefined;
    case "skeptic_regression": {
      const path = lesson.paths.find(safePath);
      return `fixes${path === undefined ? "" : ` in ${path}`} that break nearby inputs that worked before${inBrackets(lesson.error)}`;
    }
    case "skeptic_other_files":
      return "changing any file but the Skeptic's own test file";
    case "skeptic_file_shape":
      return "anything but imports and plain test functions, each listed once, in the Skeptic's file";
  }
}

const LESSON = /^AVOID: [\w .,:;'"()/-]+$/;

/** Whether text has the shape of a lesson: one short line of plain characters. */
export const isLesson = (text: string) => text.length <= MAX_LESSON && LESSON.test(text);

/** The lesson in words, or undefined when no safe sentence can be made of it. */
export function lessonText(lesson: Lesson): string | undefined {
  const words = advice(lesson);
  const text = words === undefined ? "" : `AVOID: ${words}`.slice(0, MAX_LESSON).trim();
  return isLesson(text) ? text : undefined;
}

/** How much a lesson weighs before `omega-memory` puts it below taught policy: late, costly rejections count more. */
export const importanceOf = (lesson: Lesson) => (["skeptic_regression", "sonar_rule", "gate_condition", "banked_tests"].includes(lesson.kind) ? 0.9 : 0.8);
