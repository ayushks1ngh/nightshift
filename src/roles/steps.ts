import { readFileSync } from "node:fs";
import { join } from "node:path";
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
import type { StepContext, StepFn, StepFns, StepResult } from "../omega/bug-workflow.js";
import type { TargetConfig } from "../target/config.js";
import type { TargetEnv } from "../target/env.js";
import { exec as realExec, tail, type Exec } from "../target/exec.js";
import { bugBranch, changedFiles, commitPaths, ensureWorktree, git, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import { isNode } from "../target/junit.js";
import { runTests as realRunTests } from "../target/run-tests.js";
import { crossFixCheck, regressionReason, type CrossFixHit, type CrossFixInput, type CrossFixResult } from "../bank/cross-fix.js";
import { failureGist } from "../bank/classify.js";
import { buildPrompt, schemaPath, type PromptName, type SchemaName } from "../tirion/prompts.js";
import { INCOMPLETE, runTirion as realRunTirion, type TirionAnswer, type TirionRunOptions } from "../tirion/runner.js";
import { checkFix as realCheckFix, FIX_DIR, runFixer, type FixAnswer, type FixCheckInput } from "./fixer.js";
import { locate as realLocate, type LocateInput, type LocateResult } from "./locator.js";
import { openPullRequest, prText, pushBranch } from "./publisher.js";
import { normalizeSpace, reproTestPath, VERIFY_TEST_MS, verifyReproduction, type Reproduction, type Verdict } from "./verifier.js";

/** Tirion's `--timeout` per step, in seconds. */
export const TIRION_TIMEOUT_SEC = { triage: 600, reproduce: 1200, verify: 900, fix: 2400 } as const;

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
}

/** The fix note: Tirion's answer, the round, and the diffstat of the accepted fix against the base. */
export interface FixNote extends FixAnswer {
  round: number;
  commit?: string;
  diffstat?: string;
}

/** The bug's Tirion session; triage gets its own, so the Reproducer starts clean. */
export const sessionFor = (nightId: string, bugId: string, step?: "triage") =>
  `hs-${nightId}-${bugId}${step === undefined ? "" : `-${step}`}`;

const formatUsd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

type TirionStep = keyof typeof TIRION_TIMEOUT_SEC;

interface Ask {
  /** Which timeout and session: triage has its own session; the others share the bug's. */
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
    await writeHsTest(worktree, deps.env.python, exec);
    return { worktree, base, bug: getBug(context.ledger, context.nightId, context.bug.id) as Bug };
  }

  async function ask<T>(context: StepContext, worktree: string, how: Ask, values: Record<string, string>): Promise<T> {
    const { bug, nightId, ledger, log } = context;
    const sessionId = sessionFor(nightId, bug.id, how.kind === "triage" ? "triage" : undefined);
    const result = await tirion<T>({
      cwd: worktree,
      sessionId,
      prompt: buildPrompt(how.prompt, { project: deps.config.upstream, projectRules: deps.config.projectRules, ...values }),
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

  const fix: StepFn = async (context) => {
    const { worktree, base, bug } = await prepare(context);
    const repro = reproOf(context);
    if (repro === undefined || bug.testPath === undefined || bug.frozenTestSha === undefined) {
      return { stop: "fix: no frozen reproduction test in the ledger" };
    }
    const { testPath, frozenTestSha } = bug;
    // Round 1 is the first fix; each failed gate adds one (D29).
    const round = bug.state === "gate_failed" ? bug.gateRounds + 2 : bug.gateRounds + 1;
    const recordAs = `fix-${round}`;
    const lastPushed = round > 1 ? getNote<string>(context.ledger, context.nightId, bug.id, "head_sha") : undefined;
    const say = (message: string) => context.log(message, bug.id);
    const area = triageArea(context);
    const regression = area === REGRESSION_AREA;
    const stableStyle = area === STYLE_AREA || regression ? deps.config.preview : undefined;

    const firstPrompt = async (): Promise<[PromptName, Record<string, string>]> => {
      if (round === 1) {
        return ["fix", { ...report(context), testPath, testId: repro.testId, failure: await failureText(worktree, repro.testId), culprit: await culpritText(context) }];
      }
      const findings = getNote<{ findings: string }>(context.ledger, context.nightId, bug.id, "gate_findings")?.findings ?? "(no findings were recorded)";
      return ["fix-gate", { round: String(round), maxRounds: String(MAX_GATE_ROUNDS), findings, testPath }];
    };

    const outcome = await runFixer({
      attemptsUsed: triesUsed(context, recordAs),
      ask: async (reason) => {
        const [prompt, values] = reason === undefined ? await firstPrompt() : ["fix-retry" as const, { reason, testPath }];
        const answer = await ask<FixAnswer>(context, worktree, { kind: "fix", recordAs, prompt, schema: "fix" }, values);
        setNote(context.ledger, context.nightId, bug.id, "fix", { ...answer, round });
        return answer;
      },
      check: async () => {
        const verdict = await (deps.checkFix ?? realCheckFix)({
          worktree,
          base,
          testPath,
          testId: repro.testId,
          frozenSha: frozenTestSha,
          testDir: deps.config.testDir,
          baseline: deps.baseline,
          stableStyle,
          regression,
          exec,
          runTests: deps.runTests,
        });
        // A gate round must change something, or the same commit would be pushed and fail again.
        if (verdict.ok && lastPushed !== undefined && (await changedFiles(worktree, lastPushed, exec)).length === 0) {
          return { ok: false, reason: `nothing changed since commit ${lastPushed.slice(0, 12)}, the one the gate failed on` };
        }
        return verdict.ok && deps.bank === true ? crossCheck(context, worktree, base) : verdict;
      },
      commit: async () => {
        const note = getNote<FixNote>(context.ledger, context.nightId, bug.id, "fix");
        const message = `Hindsight fix for upstream issue ${upstreamIssueNumber(bug.id)} (round ${round})\n\n${scrubUpstreamMentions(note?.summary ?? "")}`;
        const commit = await commitPaths(worktree, [FIX_DIR], message, exec);
        const diffstat = (await git(exec, worktree, ["diff", "--stat", base, commit, "--", FIX_DIR])).trimEnd();
        setNote(context.ledger, context.nightId, bug.id, "fix", { summary: "", filesChanged: [], ...note, round, commit, diffstat });
        return commit;
      },
      log: say,
    });
    if (!outcome.accepted) {
      return { stop: `fix: ${outcome.reason}` };
    }
    return { data: { fixCommit: outcome.commit, round } };
  };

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
    return result.regressions.length === 0 ? { ok: true } : { ok: false, reason: regressionReason(result.regressions) };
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

  return { triage, reproduce, verify, locate, fix, publish };
}
