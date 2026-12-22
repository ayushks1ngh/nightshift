import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { JsonObject } from "@future-agi/omega-core";
import { MAX_GATE_ROUNDS } from "../bug/states.js";
import type { GitHub } from "../github/api.js";
import { scrubUpstreamMentions, upstreamIssueNumber } from "../github/mentions.js";
import {
  getBug,
  getNight,
  bankTest,
  getNote,
  listTirionRuns,
  recordTirionRun,
  setNote,
  setPrNumber,
  type Baseline,
  type Bug,
} from "../ledger/index.js";
import type { CrewMemory } from "../memory/crew-memory.js";
import { errorClassOf, type CrewRole, type Lesson } from "../memory/lessons.js";
import type { StepContext, StepFn, StepFns, StepResult } from "../omega/bug-workflow.js";
import type { TargetConfig } from "../target/config.js";
import type { TargetEnv } from "../target/env.js";
import { exec as realExec, tail, type Exec } from "../target/exec.js";
import {
  bugBranch,
  changedFiles,
  commitPaths,
  DEFAULT_WORKTREES_ROOT,
  ensureWorktree,
  existingAt,
  freshDetachedWorktree,
  git,
  removeWorktree,
  type Clone,
} from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests } from "../target/run-tests.js";
import { crossFixCheck, regressionReason, type CrossFixHit, type CrossFixInput, type CrossFixResult } from "../bank/cross-fix.js";
import { failureGist } from "../bank/classify.js";
import { buildPrompt, schemaPath, targetValues, type PromptName, type SchemaName } from "../tirion/prompts.js";
import { QuotaExhaustedError } from "../tirion/quota.js";
import { INCOMPLETE, runTirion as realRunTirion, type TirionAnswer, type TirionRunOptions } from "../tirion/runner.js";
import {
  checkFix as realCheckFix,
  FIX_DIR,
  runFixer,
  SUITE_MS,
  type FixAnswer,
  type FixCheckInput,
  type FixOutcome,
  type KeptTest,
} from "./fixer.js";
import { locate as realLocate, type LocateInput, type LocateResult } from "./locator.js";
import { openPullRequest, prText, pushBranch } from "./publisher.js";
import {
  answerTests,
  gapIntents,
  judge,
  MAX_SKEPTIC_TESTS,
  namesOf,
  parseTestFile,
  readSkepticFile,
  sideOf,
  skepticLine,
  skepticTestPath,
  suiteWith,
  writeKept,
  type Side,
  type SkepticAnswer,
  type SkepticNote,
  type SkepticTest,
} from "./skeptic.js";
import {
  normalizeSpace,
  previewProblem,
  reproTestPath,
  sha256File,
  VERIFY_TEST_MS,
  verifyReproduction,
  type Reproduction,
  type Verdict,
} from "./verifier.js";

/** Tirion's `--timeout` per step, in seconds. */
export const TIRION_TIMEOUT_SEC = { triage: 600, reproduce: 1200, verify: 900, fix: 2400, skeptic: 1200 } as const;

/** How much of the culprit's diff goes into the fix prompt. */
export const CULPRIT_DIFF_LINES = 300;

export interface TriageVerdict {
  kind: "bug" | "not_bug" | "needs_info" | "out_of_scope" | "suspicious";
  reason: string;
  /** `style`, `regression`, `crash`, `invalid_output`, `unstable` or `other`; free text in notes of older nights. */
  area: string;
  question?: string;
}

/** The triage area of a formatting style defect: its fix must not change stable output (D41). */
export const STYLE_AREA = "style";
/**
 * The triage area of a stable-style regression: its test runs without preview, and its fix may change
 * stable output only for that test's input (D46).
 */
export const REGRESSION_AREA = "regression";

export interface RealStepDeps {
  config: TargetConfig;
  clone: Clone;
  env: TargetEnv;
  /** The full suite at the night's base; the Fixer's checks compare against it. */
  baseline: Baseline;
  /** The fork and a token that may push and open PRs; the publish step needs it. */
  github?: GitHub;
  worktreesRoot?: string;
  exec?: Exec;
  runTirion?: <T>(options: TirionRunOptions) => Promise<TirionAnswer<T>>;
  runTests?: typeof realRunTests;
  /** Replaces the Verifier's test run; for tests. */
  check?: (repro: Reproduction) => Promise<Verdict>;
  /** Replace the Locator, the Fixer's checks and the push; for tests. */
  locate?: (input: LocateInput) => Promise<LocateResult>;
  checkFix?: (input: FixCheckInput) => Promise<Verdict>;
  push?: typeof pushBranch;
  /** The claim lease for push and open-PR effects. */
  claimLeaseMs?: number;
  /**
   * Where a bug's work happens and the commit it starts from. By default, a worktree of the clone at
   * the night's base; the backtest gives each bug a workspace with no history (D36).
   */
  workspace?: (context: StepContext) => Promise<{ worktree: string; base: string }>;
  /**
   * Live nights only: keep each accepted reproduction in the bug bank, and run the other banked tests
   * against each fix that passes its checks (D55).
   */
  bank?: boolean;
  /** Replaces the cross-fix check; for tests. */
  crossFix?: (input: CrossFixInput) => Promise<CrossFixResult>;
  /**
   * Runs the Skeptic's challenge between fix and publish (D56). Off unless `true`; `false` is
   * `--no-skeptic`, and the report says the step was skipped.
   */
  skeptic?: boolean;
  /**
   * Live nights only: what the crew learned about the target. Rejections by code add to it, and each
   * prompt gets the lessons for its role (D59).
   */
  memory?: CrewMemory;
}

/** The fix note: Tirion's answer, the round, and the diffstat of the accepted fix against the base. */
export interface FixNote extends FixAnswer {
  round: number;
  commit?: string;
  diffstat?: string;
}

/** The bug's Tirion session; triage gets its own, so the Reproducer starts clean. */
export const sessionFor = (nightId: string, bugId: string, step?: "triage" | "skeptic") =>
  `hs-${nightId}-${bugId}${step === undefined ? "" : `-${step}`}`;

const formatUsd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

type TirionStep = keyof typeof TIRION_TIMEOUT_SEC;

/** Whose lessons a prompt gets: a retry after the Verifier's rejection is still the Reproducer's work. */
const ROLE_OF: Readonly<Record<TirionStep, CrewRole>> = { triage: "triage", reproduce: "reproducer", verify: "reproducer", fix: "fixer", skeptic: "skeptic" };

interface Ask {
  /** Which timeout and session: triage and the Skeptic have their own sessions; the others share the bug's. */
  kind: TirionStep;
  /** The name the launch is recorded under in `tirion_runs`, such as `fix-2`. */
  recordAs: string;
  prompt: PromptName;
  schema: SchemaName;
}

/** The real work-lane steps: Tirion triages, reproduces and fixes; plain code verifies, locates and publishes. */
export function realSteps(deps: RealStepDeps): StepFns {
  const exec = deps.exec ?? realExec;
  const tirion = deps.runTirion ?? realRunTirion;
  const runTests = deps.runTests ?? realRunTests;

  async function where(context: StepContext): Promise<{ worktree: string; base: string }> {
    if (deps.workspace !== undefined) {
      return deps.workspace(context);
    }
    const night = getNight(context.ledger, context.nightId);
    if (night === undefined) {
      throw new Error(`night ${context.nightId} is not in the ledger`);
    }
    const worktree = await ensureWorktree(deps.clone, context.nightId, context.bug.id, night.baseSha, {
      root: deps.worktreesRoot,
      exec,
    });
    return { worktree, base: night.baseSha };
  }

  async function prepare(context: StepContext): Promise<{ worktree: string; base: string; bug: Bug }> {
    const { worktree, base } = await where(context);
    await writeHsTest(worktree, deps.env.python, exec, deps.config.cacheEnv);
    return { worktree, base, bug: getBug(context.ledger, context.nightId, context.bug.id) as Bug };
  }

  const memoryContext = (context: StepContext) => ({
    ledger: context.ledger,
    nightId: context.nightId,
    bugId: context.bug.id,
    log: (message: string) => context.log(message, context.bug.id),
  });

  /** Keeps what one rejection by code taught; `which` names the rejection within the bug, the same after a restart. */
  async function learn(context: StepContext, role: CrewRole, which: string, lessons: readonly Lesson[] | (() => Promise<Lesson[]>) = []): Promise<void> {
    await deps.memory?.record(memoryContext(context), { role, observation: `${context.nightId}/${context.bug.id}/${which}`, lessons });
  }

  async function ask<T>(context: StepContext, worktree: string, how: Ask, values: Record<string, string>): Promise<T> {
    const { bug, nightId, ledger, log } = context;
    const sessionId = sessionFor(nightId, bug.id, how.kind === "triage" || how.kind === "skeptic" ? how.kind : undefined);
    const lessons = (await deps.memory?.promptBlock(memoryContext(context), { role: ROLE_OF[how.kind], step: how.recordAs, prompt: how.prompt })) ?? "";
    const result = await tirion<T>({
      cwd: worktree,
      sessionId,
      prompt: `${buildPrompt(how.prompt, { ...targetValues(deps.config), ...values })}${lessons}`,
      schemaPath: schemaPath(how.schema),
      timeoutSec: TIRION_TIMEOUT_SEC[how.kind],
      // A reproduction or a fix is checked by our code running the tests, so an `incomplete` run's
      // valid answer is safe to use (D27). A triage verdict is not checked by code, so never for triage.
      acceptIncomplete: how.kind !== "triage",
      log: (message) => log(message, bug.id),
      onLaunch: (launch) => {
        const cost = recordTirionRun(ledger, nightId, {
          bugId: bug.id,
          step: how.recordAs,
          sessionId,
          exitCode: launch.exitCode,
          exitClassification: launch.exitClassification,
          ...(launch.turnCostUsdMicros === undefined ? {} : { costUsdMicros: launch.turnCostUsdMicros }),
          ...(launch.sessionCostUsdMicros === undefined ? {} : { sessionCostUsdMicros: launch.sessionCostUsdMicros }),
          permissionDecisions: launch.permissionDecisions,
        });
        log(
          `tirion ${how.recordAs} session ${sessionId}: ${launch.exitClassification}, ` +
            `${launch.permissionDecisions} permission decision(s), est. ${formatUsd(cost.costUsdMicros)}`,
          bug.id,
        );
      },
    });
    return result.answer;
  }

  // Launches of one recorded step whose answer may have been used: they ended well, or `incomplete` (D27).
  const triesUsed = (context: StepContext, recordAs: string) =>
    listTirionRuns(context.ledger, context.nightId, context.bug.id).filter(
      (run) => run.step === recordAs && (run.exitCode === 0 || run.exitClassification === INCOMPLETE),
    ).length;

  const report = (context: StepContext) => ({
    title: context.bug.title,
    body: context.bug.body ?? "",
    url: context.bug.url ?? "",
  });

  const triageArea = (context: StepContext) => getNote<TriageVerdict>(context.ledger, context.nightId, context.bug.id, "triage")?.area ?? "";

  // The verified reproduction: kept in the ledger by the verify step; older nights passed it along only.
  const reproOf = (context: StepContext) =>
    getNote<Reproduction>(context.ledger, context.nightId, context.bug.id, "repro") ?? (context.previous.repro as Reproduction | undefined);

  const triage: StepFn = async (context) => {
    const { worktree } = await prepare(context);
    const verdict = await ask<TriageVerdict>(context, worktree, { kind: "triage", recordAs: "triage", prompt: "triage", schema: "triage" }, report(context));
    if (verdict.kind !== "bug") {
      const question = verdict.question?.trim() ? ` (ask: ${verdict.question.trim()})` : "";
      return { stop: `triage: ${verdict.kind}: ${verdict.reason}${question}` };
    }
    setNote(context.ledger, context.nightId, context.bug.id, "triage", verdict);
    return { data: { triage: { ...verdict } } };
  };

  const reproduce: StepFn = async (context) => {
    const { worktree } = await prepare(context);
    const testPath = reproTestPath(deps.config, context.bug.id);
    const repro = await ask<Reproduction>(context, worktree, { kind: "reproduce", recordAs: "reproduce", prompt: "reproduce", schema: "reproduce" }, {
      ...report(context),
      testPath,
      area: triageArea(context) || "unknown",
    });
    return { data: { repro: { ...repro } } };
  };

  const verify: StepFn = async (context): Promise<StepResult> => {
    const first = context.previous.repro as Reproduction | undefined;
    if (first === undefined || typeof first.testId !== "string") {
      return { stop: "verify: the reproduce step returned no reproduction" };
    }
    const { worktree, base } = await prepare(context);
    const expectedPath = reproTestPath(deps.config, context.bug.id);
    // Retries already spent survive a restart (D23, D27).
    const outcome = await verifyReproduction({
      ledger: context.ledger,
      nightId: context.nightId,
      bugId: context.bug.id,
      worktree,
      base,
      expectedPath,
      first,
      retriesUsed: triesUsed(context, "verify"),
      exec,
      runTests: deps.runTests,
      check: deps.check,
      // A style bug's test must turn preview on before it is frozen (D44); the Fixer checks it again (D41).
      // A regression's test asserts the earlier stable output, without preview (D46).
      preview: triageArea(context) === STYLE_AREA ? deps.config.preview : undefined,
      log: (message) => context.log(message, context.bug.id),
      onReject: (verdict, retries) => learn(context, "reproducer", `verify#${retries}`, verdict.lessons),
      retry: (reason) =>
        ask<Reproduction>(context, worktree, { kind: "verify", recordAs: "verify", prompt: "retry", schema: "reproduce" }, {
          reason,
          testPath: expectedPath,
          testId: first.testId,
        }),
    });
    if (!outcome.accepted) {
      return { stop: `verify: ${outcome.reason}` };
    }
    const failure = outcome.failure === undefined ? {} : { failure: outcome.failure };
    setNote(context.ledger, context.nightId, context.bug.id, "repro", { ...outcome.repro, ...failure });
    if (deps.bank === true) {
      const banked = bankTest(context.ledger, {
        target: deps.config.key,
        bugId: context.bug.id,
        issue: Number(upstreamIssueNumber(context.bug.id)),
        testPath: expectedPath,
        testId: outcome.repro.testId,
        testText: readFileSync(join(worktree, expectedPath), "utf8"),
        sha256: outcome.sha256,
        expectedSymptom: outcome.repro.expectedSymptom,
        failureGist: outcome.failure === undefined ? normalizeSpace(outcome.repro.expectedSymptom) : failureGist(outcome.failure),
        baseSha: base,
        nightId: context.nightId,
        needsPreview: triageArea(context) === STYLE_AREA && deps.config.preview !== undefined,
        source: "verifier",
      });
      context.log(`bug bank: reproduction ${banked === "unchanged" ? "already banked" : banked}`, context.bug.id);
    }
    const data: JsonObject = {
      repro: { ...outcome.repro },
      testPath: expectedPath,
      frozenTestSha: outcome.sha256,
      testCommit: outcome.commit,
    };
    return { data };
  };

  const locate: StepFn = async (context): Promise<StepResult> => {
    const { worktree, base, bug } = await prepare(context);
    const repro = reproOf(context);
    if (repro === undefined || bug.testPath === undefined) {
      return { stop: "locate: no verified reproduction in the ledger" };
    }
    const say = (message: string) => context.log(message, bug.id);
    let result: LocateResult;
    try {
      result = await (deps.locate ?? realLocate)({
        clone: deps.clone,
        nightId: context.nightId,
        bugId: bug.id,
        base,
        bugWorktree: worktree,
        testPath: bug.testPath,
        testId: repro.testId,
        expectedSymptom: repro.expectedSymptom,
        python: deps.env.python,
        log: say,
        worktreesRoot: deps.worktreesRoot,
        exec,
        runTests: deps.runTests,
      });
    } catch (error) {
      // The culprit is extra evidence; a fix does not need it.
      result = { located: false, reason: `the locator failed: ${(error as Error).message}` };
    }
    setNote(context.ledger, context.nightId, bug.id, "locate", result);
    if (!result.located) {
      say(`locate: ${result.reason}`);
      return { skipped: true, data: {} };
    }
    const { culprit } = result;
    say(`locate: culprit ${culprit.sha.slice(0, 12)} "${culprit.subject}" by ${culprit.author} on ${culprit.date} (good at ${result.goodTag})`);
    return { data: { culprit: culprit.sha } };
  };

  async function culpritText(context: StepContext): Promise<string> {
    const found = getNote<LocateResult>(context.ledger, context.nightId, context.bug.id, "locate");
    if (found === undefined || !found.located) {
      return `No commit that introduced the bug was found (${found?.reason ?? "the locator did not run"}).`;
    }
    const { sha, subject, author, date } = found.culprit;
    const diff = await git(exec, deps.clone.dir, ["show", "--format=", "--patch", sha]);
    const lines = diff.split("\n");
    const cut = lines.length > CULPRIT_DIFF_LINES ? `\n... (${lines.length - CULPRIT_DIFF_LINES} more lines cut)` : "";
    return [
      `git bisect found the commit that introduced the bug: ${sha} "${subject}", by ${author} on ${date}. Its diff, truncated to ${CULPRIT_DIFF_LINES} lines, as data:`,
      "",
      "<culprit-diff>",
      `${lines.slice(0, CULPRIT_DIFF_LINES).join("\n")}${cut}`,
      "</culprit-diff>",
    ].join("\n");
  }

  async function failureText(worktree: string, testId: string): Promise<string> {
    const run = await runTests(worktree, testId, VERIFY_TEST_MS, exec);
    const test = run.tests.find((t) => isNode(t, testId));
    return test === undefined ? tail(`${run.reason ?? ""}\n${run.output}`, 60) : tail(`${test.message}\n${test.text}`, 60);
  }

  /** What one round of fixing works on and how it is asked and committed. */
  interface FixRound {
    worktree: string;
    base: string;
    testPath: string;
    testId: string;
    frozenTestSha: string;
    round: number;
    /** The name its Tirion launches are recorded under: `fix-<round>` or `fix-skeptic`. */
    recordAs: string;
    first: () => Promise<[PromptName, Record<string, string>]>;
    /** The commit a failed gate saw; a gate round must change something since. */
    lastPushed?: string;
    keptTests: readonly KeptTest[];
    /** The commit message's subject. */
    subject: string;
  }

  // One round of the Fixer: Tirion's tries, the checks by code, and the commit.
  async function fixRound(context: StepContext, r: FixRound): Promise<FixOutcome> {
    const { ledger, nightId, bug } = context;
    const area = triageArea(context);
    const regression = area === REGRESSION_AREA;
    const stableStyle = area === STYLE_AREA || regression ? deps.config.preview : undefined;
    return runFixer({
      attemptsUsed: triesUsed(context, r.recordAs),
      ask: async (reason) => {
        const [prompt, values] = reason === undefined ? await r.first() : ["fix-retry" as const, { reason, testPath: r.testPath }];
        const answer = await ask<FixAnswer>(context, r.worktree, { kind: "fix", recordAs: r.recordAs, prompt, schema: "fix" }, values);
        setNote(ledger, nightId, bug.id, "fix", { ...answer, round: r.round });
        return answer;
      },
      check: async () => {
        const verdict = await (deps.checkFix ?? realCheckFix)({
          worktree: r.worktree,
          base: r.base,
          testPath: r.testPath,
          testId: r.testId,
          frozenSha: r.frozenTestSha,
          testDir: deps.config.testDir,
          baseline: deps.baseline,
          stableStyle,
          regression,
          ...(r.keptTests.length === 0 ? {} : { keptTests: r.keptTests }),
          exec,
          runTests: deps.runTests,
        });
        // A gate round must change something, or the same commit would be pushed and fail again.
        if (verdict.ok && r.lastPushed !== undefined && (await changedFiles(r.worktree, r.lastPushed, exec)).length === 0) {
          return { ok: false, reason: `nothing changed since commit ${r.lastPushed.slice(0, 12)}, the one the gate failed on`, lessons: [{ kind: "no_change" }] };
        }
        return verdict.ok && deps.bank === true ? crossCheck(context, r.worktree, r.base) : verdict;
      },
      commit: async () => {
        const note = getNote<FixNote>(ledger, nightId, bug.id, "fix");
        const message = `${r.subject}\n\n${scrubUpstreamMentions(note?.summary ?? "")}`;
        const commit = await commitPaths(r.worktree, [FIX_DIR], message, exec);
        const diffstat = (await git(exec, r.worktree, ["diff", "--stat", r.base, commit, "--", FIX_DIR])).trimEnd();
        setNote(ledger, nightId, bug.id, "fix", { summary: "", filesChanged: [], ...note, round: r.round, commit, diffstat });
        return commit;
      },
      onReject: (verdict, attempt) => learn(context, "fixer", `${r.recordAs}#${attempt}`, verdict.lessons),
      log: (message) => context.log(message, bug.id),
    });
  }

  // The Skeptic's tests a fix must keep as they are, once committed beside the frozen test.
  const keptBy = (context: StepContext): KeptTest[] => {
    const note = getNote<SkepticNote>(context.ledger, context.nightId, context.bug.id, "skeptic");
    return note?.keptSha === undefined ? [] : [{ path: note.path, sha256: note.keptSha, mustPass: true }];
  };

  const fix: StepFn = async (context) => {
    const { worktree, base, bug } = await prepare(context);
    const repro = reproOf(context);
    if (repro === undefined || bug.testPath === undefined || bug.frozenTestSha === undefined) {
      return { stop: "fix: no frozen reproduction test in the ledger" };
    }
    const { testPath, frozenTestSha } = bug;
    // Round 1 is the first fix; each failed gate adds one (D29).
    const round = bug.state === "gate_failed" ? bug.gateRounds + 2 : bug.gateRounds + 1;
    const outcome = await fixRound(context, {
      worktree,
      base,
      testPath,
      testId: repro.testId,
      frozenTestSha,
      round,
      recordAs: `fix-${round}`,
      lastPushed: round > 1 ? getNote<string>(context.ledger, context.nightId, bug.id, "head_sha") : undefined,
      keptTests: keptBy(context),
      subject: `Hindsight fix for upstream issue ${upstreamIssueNumber(bug.id)} (round ${round})`,
      first: async () => {
        if (round === 1) {
          return ["fix", { ...report(context), testPath, testId: repro.testId, failure: await failureText(worktree, repro.testId), culprit: await culpritText(context) }];
        }
        const findings = getNote<{ findings: string }>(context.ledger, context.nightId, bug.id, "gate_findings")?.findings ?? "(no findings were recorded)";
        return ["fix-gate", { round: String(round), maxRounds: String(MAX_GATE_ROUNDS), findings, testPath }];
      },
    });
    if (!outcome.accepted) {
      return { stop: `fix: ${outcome.reason}` };
    }
    return { data: { fixCommit: outcome.commit, round } };
  };

  /** What the challenge step works on. */
  interface Challenge {
    worktree: string;
    base: string;
    path: string;
    testPath: string;
    testId: string;
    frozenTestSha: string;
    fixCommit: string;
    round: number;
  }

  const saveSkeptic = (context: StepContext, note: SkepticNote) => setNote(context.ledger, context.nightId, context.bug.id, "skeptic", note);

  /**
   * The Skeptic's challenge (D56): one Tirion turn in its own session writes at most 5 tests; code
   * checks the answer, runs each test on the base tree and on the fixed tree, and decides. A
   * regression sends the fix back to the Fixer once; extra proof is committed beside the frozen test;
   * gaps go to the PR as open questions. Each phase is kept in the `skeptic` note, so a restart goes
   * on where it was and never asks the Skeptic again.
   */
  const challenge: StepFn = async (context): Promise<StepResult> => {
    const say = (message: string) => context.log(message, context.bug.id);
    const path = skepticTestPath(deps.config, context.bug.id);
    let note = getNote<SkepticNote>(context.ledger, context.nightId, context.bug.id, "skeptic");
    if (note?.done === true) {
      return { data: {} };
    }
    if (deps.skeptic !== true) {
      const why = deps.skeptic === false ? "--no-skeptic" : "the Skeptic is off for this run";
      saveSkeptic(context, { path, skipped: why, tests: [], done: true });
      say(`challenge: Skeptic skipped (${why})`);
      return { skipped: true, data: {} };
    }
    const { worktree, base, bug } = await prepare(context);
    const repro = reproOf(context);
    const fixNote = getNote<FixNote>(context.ledger, context.nightId, bug.id, "fix");
    // During the Fixer's second round the `fix` note may have no commit yet; the Skeptic's note keeps the first.
    const fixCommit = note?.fixCommit ?? fixNote?.commit;
    if (repro === undefined || bug.testPath === undefined || bug.frozenTestSha === undefined || fixNote === undefined || fixCommit === undefined) {
      return { stop: "challenge: no frozen test or committed fix in the ledger" };
    }
    const c: Challenge = {
      worktree,
      base,
      path,
      testPath: bug.testPath,
      testId: repro.testId,
      frozenTestSha: bug.frozenTestSha,
      fixCommit,
      round: fixNote.round,
    };
    if (note === undefined) {
      note = { ...(await skepticTurn(context, c)), fixCommit };
      saveSkeptic(context, note);
    }
    if (note.rejected !== undefined) {
      await restore(worktree, c.fixCommit);
      saveSkeptic(context, { ...note, done: true });
      say(`challenge: the Skeptic's answer was rejected, the fix stands: ${note.rejected.split("\n")[0]}`);
      return { data: {} };
    }
    if (note.tests.some((t) => t.outcome === undefined)) {
      note = { ...note, tests: await judgeAll(context, c, note) };
      saveSkeptic(context, note);
      say(`challenge: ${skepticLine(note)}`);
    }
    const regressions = note.tests.filter((t) => t.outcome === "regression");
    if (regressions.length > 0 && note.refixed !== true) {
      if (note.sentBack !== true) {
        await learn(context, "fixer", "skeptic#1", () => regressionLessons(c, regressions));
        note = { ...note, sentBack: true };
        saveSkeptic(context, note);
        say(`challenge: ${regressions.length} Skeptic test(s) pass without the fix and fail with it; sending the fix back to the Fixer once`);
      }
      return refix(context, c, note, regressions);
    }
    if (regressions.length > 0) {
      return regressionStop(context, note, regressions);
    }
    await keep(context, c, note);
    return { data: {} };
  };

  // The code the fix changed and the error it caused, never the test's intent: that is a model's text,
  // written after it read the report (D59).
  async function regressionLessons(c: Challenge, regressions: readonly SkepticTest[]): Promise<Lesson[]> {
    const changed = (await changedFiles(c.worktree, c.base, exec)).filter((path) => path.startsWith(FIX_DIR));
    const paths = await existingAt(c.worktree, c.base, changed, exec);
    const side = regressions[0]?.fixed;
    return [{ kind: "skeptic_regression", paths, error: side?.status === "fail" ? errorClassOf(side.gist) : undefined }];
  }

  // Puts the worktree back at the commit, dropping whatever the Skeptic changed. Ignored files (hs-test) stay.
  async function restore(worktree: string, commit: string): Promise<void> {
    await git(exec, worktree, ["reset", "--quiet", "--hard", commit]);
    await git(exec, worktree, ["clean", "-f", "-d", "-q"]);
  }

  const STYLE_PREVIEW_RULE =
    "This is a formatting style bug, and the project's rules put a style fix behind preview: every test must format with preview on " +
    "(for example `black.Mode(preview=True)`), as the frozen test does.";

  // The Skeptic's one turn and the checks on its answer; a failed turn rejects the answer, not the fix.
  async function skepticTurn(context: StepContext, c: Challenge): Promise<SkepticNote> {
    const style = triageArea(context) === STYLE_AREA && deps.config.preview !== undefined;
    let answer: SkepticAnswer | undefined;
    // A turn that ran before a restart is not run again; its file is judged without the intents.
    if (triesUsed(context, "skeptic") === 0) {
      // A turn cut short by a kill or the quota may have left files behind.
      await restore(c.worktree, c.fixCommit);
      const diff = (await git(exec, c.worktree, ["diff", c.base, c.fixCommit, "--", FIX_DIR])).split("\n");
      const cut = diff.length > CULPRIT_DIFF_LINES ? `\n... (${diff.length - CULPRIT_DIFF_LINES} more lines cut)` : "";
      try {
        answer = await ask<SkepticAnswer>(context, c.worktree, { kind: "skeptic", recordAs: "skeptic", prompt: "skeptic", schema: "skeptic" }, {
          ...report(context),
          testPath: c.testPath,
          frozenTest: readFileSync(join(c.worktree, c.testPath), "utf8"),
          fixDiff: `${diff.slice(0, CULPRIT_DIFF_LINES).join("\n")}${cut}`,
          diffLines: String(CULPRIT_DIFF_LINES),
          skepticPath: c.path,
          maxTests: String(MAX_SKEPTIC_TESTS),
          previewRule: style ? STYLE_PREVIEW_RULE : deps.config.preview === undefined ? "Call the project the way the frozen test does." : "Format the way the frozen test does.",
        });
      } catch (error) {
        if (error instanceof QuotaExhaustedError) {
          throw error;
        }
        return { path: c.path, rejected: `the Skeptic's turn failed: ${(error as Error).message}`, tests: [] };
      }
    }
    const rejected = async (why: string, ...lessons: Lesson[]): Promise<SkepticNote> => {
      await learn(context, "skeptic", "skeptic-answer", lessons);
      return { path: c.path, rejected: why, tests: [] };
    };
    const problem = await skepticProblem(c, style);
    if (problem !== undefined) {
      return rejected(problem.why, ...problem.lessons);
    }
    const text = readSkepticFile(c.worktree, c.path);
    const file = parseTestFile(text);
    if (typeof file === "string") {
      return rejected(`${c.path}: ${file}`, { kind: "skeptic_file_shape" });
    }
    const tests =
      answer === undefined
        ? file.tests.map((t) => ({ testId: `${c.path}::${t.name}`, intent: "(intent not kept: the answer was lost in a restart)" }))
        : answerTests(answer, file, c.path);
    return typeof tests === "string" ? rejected(tests, { kind: "skeptic_file_shape" }) : { path: c.path, text, tests };
  }

  // Why the worktree breaks the Skeptic's rules: only its own file is new, and the frozen test is as it was.
  async function skepticProblem(c: Challenge, style: boolean): Promise<{ why: string; lessons: Lesson[] } | undefined> {
    const changed = await changedFiles(c.worktree, c.fixCommit, exec);
    const others = changed.filter((p) => p !== c.path);
    if (others.length > 0) {
      return { why: `the Skeptic may only add ${c.path}, but the worktree also changes ${others.join(", ")}`, lessons: [{ kind: "skeptic_other_files" }] };
    }
    if (!changed.includes(c.path)) {
      return { why: `the Skeptic wrote no ${c.path}`, lessons: [] };
    }
    if (sha256File(join(c.worktree, c.testPath)) !== c.frozenTestSha) {
      return { why: `the frozen test ${c.testPath} was changed`, lessons: [{ kind: "frozen_test_changed" }] };
    }
    const preview = previewProblem(c.worktree, c.path, style ? deps.config.preview : undefined);
    return preview === undefined ? undefined : { why: preview, lessons: [{ kind: "no_preview" }] };
  }

  // Each test on the base tree (once; kept in the note) and on the fixed tree, with the Verifier's harness.
  async function judgeAll(context: StepContext, c: Challenge, note: SkepticNote): Promise<SkepticTest[]> {
    const text = note.text as string;
    const ids = note.tests.map((t) => t.testId);
    const base = note.tests.every((t) => t.base !== undefined) ? note.tests.map((t) => t.base as Side) : await baseSides(context, c, text, ids);
    writeFileSync(join(c.worktree, c.path), text);
    const fixed = await runTests(c.worktree, ids, VERIFY_TEST_MS, exec);
    return judge(note.tests, base, fixed, c.path);
  }

  // The tests in a scratch worktree at the base: the tree without the fix.
  async function baseSides(context: StepContext, c: Challenge, text: string, ids: string[]): Promise<Side[]> {
    const scratch = resolve(deps.worktreesRoot ?? DEFAULT_WORKTREES_ROOT, context.nightId, `skeptic-base-${context.bug.id}`);
    const repo: Clone = { dir: c.worktree, config: deps.config };
    try {
      await freshDetachedWorktree(repo, scratch, c.base, exec);
      await writeHsTest(scratch, deps.env.python, exec, deps.config.cacheEnv);
      mkdirSync(dirname(join(scratch, c.path)), { recursive: true });
      writeFileSync(join(scratch, c.path), text);
      const run = await runTests(scratch, ids, VERIFY_TEST_MS, exec);
      return ids.map((id) => sideOf(run, id, c.path));
    } finally {
      await removeWorktree(repo, scratch, exec).catch(() => undefined);
    }
  }

  const findingsOf = (regressions: readonly SkepticTest[]) =>
    regressions
      .map((t) => `${t.testId}: ${t.intent}\n  without the fix: passes\n  with the fix: fails${t.fixed?.status === "fail" ? `: ${t.fixed.gist}` : ""}`)
      .join("\n");

  // The Fixer's one round with the regressions as findings, then every Skeptic test again on the new fix.
  async function refix(context: StepContext, c: Challenge, note: SkepticNote, regressions: readonly SkepticTest[]): Promise<StepResult> {
    const text = note.text as string;
    // Only the regressions sit beside the fix in this round; they are judged once it is over.
    writeKept(c.worktree, c.path, text, namesOf(regressions));
    const outcome = await fixRound(context, {
      worktree: c.worktree,
      base: c.base,
      testPath: c.testPath,
      testId: c.testId,
      frozenTestSha: c.frozenTestSha,
      round: c.round,
      recordAs: "fix-skeptic",
      keptTests: [{ path: c.path, sha256: sha256File(join(c.worktree, c.path)) }],
      subject: `Hindsight fix for upstream issue ${upstreamIssueNumber(context.bug.id)} (round ${c.round}, after the Skeptic)`,
      first: async () => ["fix-skeptic", { findings: findingsOf(regressions), skepticPath: c.path, testPath: c.testPath }],
    });
    if (!outcome.accepted) {
      return regressionStop(context, note, regressions, `; the Fixer's second fix was not accepted: ${outcome.reason}`);
    }
    const again: SkepticNote = { ...note, refixed: true, tests: await judgeAll(context, c, { ...note, tests: note.tests.map((t) => ({ ...t, outcome: undefined })) }) };
    const left = again.tests.filter((t) => t.outcome === "regression");
    if (left.length > 0) {
      await learn(context, "fixer", "skeptic#2", () => regressionLessons(c, left));
    }
    saveSkeptic(context, again);
    context.log(`challenge: after the Fixer's second fix: ${skepticLine(again)}`, context.bug.id);
    if (left.length > 0) {
      return regressionStop(context, again, left);
    }
    await keep(context, c, again);
    return { data: {} };
  }

  function regressionStop(context: StepContext, note: SkepticNote, regressions: readonly SkepticTest[], extra = ""): StepResult {
    saveSkeptic(context, { ...note, done: true });
    return { stop: `Skeptic found a regression: ${regressions.map((t) => t.testId).join(", ")} pass without the fix and fail with it${extra}` };
  }

  // Commits the extra proof beside the frozen test once it passes inside the full suite; the rest is dropped.
  async function keep(context: StepContext, c: Challenge, note: SkepticNote): Promise<void> {
    let tests = note.tests;
    let kept = tests.filter((t) => t.outcome === "extra_proof");
    if (kept.length > 0) {
      writeKept(c.worktree, c.path, note.text as string, namesOf(kept));
      const suite = await runTests(c.worktree, suiteWith(deps.config.testDir, c.path), SUITE_MS, exec);
      const failing = kept.filter((t) => sideOf(suite, t.testId, c.path).status !== "pass");
      if (failing.length > 0) {
        context.log(`challenge: dropped ${failing.map((t) => t.testId).join(", ")}: it does not pass inside the full suite`, context.bug.id);
        const dropped = new Set(failing.map((t) => t.testId));
        tests = tests.map((t) => (dropped.has(t.testId) ? { ...t, outcome: "not_informative" as const } : t));
        kept = kept.filter((t) => !dropped.has(t.testId));
        if (kept.length > 0) {
          writeKept(c.worktree, c.path, note.text as string, namesOf(kept));
        }
      }
    }
    let keptSha: string | undefined;
    if (kept.length === 0) {
      rmSync(join(c.worktree, c.path), { force: true });
    } else {
      const issue = upstreamIssueNumber(context.bug.id);
      await commitPaths(c.worktree, [c.path], `Add the Skeptic's tests for upstream issue ${issue}`, exec);
      keptSha = sha256File(join(c.worktree, c.path));
    }
    const done: SkepticNote = { ...note, tests, ...(keptSha === undefined ? {} : { keptSha }), done: true };
    saveSkeptic(context, done);
    context.log(`challenge: ${skepticLine(done)}${kept.length === 0 ? "" : `; kept ${kept.length} in ${c.path}`}`, context.bug.id);
  }

  // The other banked tests against the fix (D55): a regression rejects it; what it also fixes goes to the PR.
  async function crossCheck(context: StepContext, worktree: string, base: string): Promise<Verdict> {
    const result = await (deps.crossFix ?? crossFixCheck)({
      ledger: context.ledger,
      nightId: context.nightId,
      config: deps.config,
      clone: deps.clone,
      bugId: context.bug.id,
      worktree,
      base,
      python: deps.env.python,
      log: (message) => context.log(message, context.bug.id),
      worktreesRoot: deps.worktreesRoot,
      exec,
      runTests: deps.runTests,
    });
    setNote(context.ledger, context.nightId, context.bug.id, "also_fixes", result.alsoFixes);
    return result.regressions.length === 0
      ? { ok: true }
      : { ok: false, reason: regressionReason(result.regressions), lessons: [{ kind: "banked_tests", count: result.regressions.length }] };
  }

  const publish: StepFn = async (context) => {
    if (deps.github === undefined) {
      throw new Error("publish: no GitHub access; GITHUB_TOKEN must be set");
    }
    const github = deps.github;
    const { worktree, bug } = await prepare(context);
    const { ledger, nightId, journal } = context;
    const round = bug.gateRounds + 1;
    const taskId = `${nightId}/${bug.id}`;
    const branch = bugBranch(nightId, bug.id);
    const sha = await (deps.push ?? pushBranch)({ journal, taskId, round, worktree, branch, token: github.token, claimLeaseMs: deps.claimLeaseMs, exec });
    setNote(ledger, nightId, bug.id, "head_sha", sha);
    context.log(`pushed ${branch} at ${sha.slice(0, 12)} (push-${round})`, bug.id);

    const located = getNote<LocateResult>(ledger, nightId, bug.id, "locate");
    const skeptic = getNote<SkepticNote>(ledger, nightId, bug.id, "skeptic");
    const text = prText({
      bugId: bug.id,
      bugTitle: bug.title,
      triageReason: getNote<TriageVerdict>(ledger, nightId, bug.id, "triage")?.reason,
      testPath: bug.testPath ?? "",
      testId: reproOf(context)?.testId ?? "",
      ...(located?.located === true
        ? { culprit: located.culprit }
        : { locateReason: located?.reason ?? "the locator did not run" }),
      fixSummary: getNote<FixAnswer>(ledger, nightId, bug.id, "fix")?.summary ?? "",
      alsoFixes: (getNote<CrossFixHit[]>(ledger, nightId, bug.id, "also_fixes") ?? []).map((hit) => hit.issue),
      skeptic: skepticLine(skeptic),
      ...(skeptic?.keptSha === undefined ? {} : { skepticPath: skeptic.path }),
      openQuestions: gapIntents(skeptic),
    });
    const pr = await openPullRequest({
      journal,
      taskId,
      github,
      branch,
      base: deps.config.defaultBranch,
      ...text,
      claimLeaseMs: deps.claimLeaseMs,
    });
    setPrNumber(ledger, nightId, bug.id, pr.number);
    context.log(`${pr.created ? "opened" : "found the open"} PR #${pr.number} on ${github.repo}`, bug.id);
    return { data: { pr: pr.number, headSha: sha } };
  };

  return { triage, reproduce, verify, locate, fix, challenge, publish };
}
