import type { JsonObject } from "@future-agi/omega-core";
import { getNight, listTirionRuns, recordTirionRun } from "../ledger/index.js";
import type { StepContext, StepFn, StepFns, StepResult } from "../omega/bug-workflow.js";
import type { TargetConfig } from "../target/config.js";
import type { TargetEnv } from "../target/env.js";
import { exec as realExec, type Exec } from "../target/exec.js";
import { ensureWorktree, type Clone } from "../target/git.js";
import { writeHsTest } from "../target/hs-test.js";
import { runTests as realRunTests } from "../target/run-tests.js";
import { buildPrompt, schemaPath, type PromptName, type SchemaName } from "../tirion/prompts.js";
import { INCOMPLETE, runTirion as realRunTirion, type TirionAnswer, type TirionRunOptions } from "../tirion/runner.js";
import { reproTestPath, verifyReproduction, type Reproduction, type Verdict } from "./verifier.js";

export const NOT_BUILT = "not built yet (task 04)";

/** Tirion's `--timeout` per step, in seconds. */
export const TIRION_TIMEOUT_SEC = { triage: 600, reproduce: 1200, verify: 900 } as const;

export interface TriageVerdict {
  kind: "bug" | "not_bug" | "needs_info" | "out_of_scope" | "suspicious";
  reason: string;
  area: string;
  question?: string;
}

export interface RealStepDeps {
  config: TargetConfig;
  clone: Clone;
  env: TargetEnv;
  worktreesRoot?: string;
  exec?: Exec;
  runTirion?: <T>(options: TirionRunOptions) => Promise<TirionAnswer<T>>;
  runTests?: typeof realRunTests;
  /** Replaces the Verifier's test run; for tests. */
  check?: (repro: Reproduction) => Promise<Verdict>;
}

/** The bug's Tirion session; triage gets its own, so the Reproducer starts clean. */
export const sessionFor = (nightId: string, bugId: string, step?: "triage") =>
  `hs-${nightId}-${bugId}${step === undefined ? "" : `-${step}`}`;

const formatUsd = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

/** The real work-lane steps: Tirion triages and reproduces, plain code verifies. */
export function realSteps(deps: RealStepDeps): StepFns {
  const exec = deps.exec ?? realExec;
  const tirion = deps.runTirion ?? realRunTirion;

  async function prepare(context: StepContext): Promise<{ worktree: string; base: string }> {
    const night = getNight(context.ledger, context.nightId);
    if (night === undefined) {
      throw new Error(`night ${context.nightId} is not in the ledger`);
    }
    const worktree = await ensureWorktree(deps.clone, context.nightId, context.bug.id, night.baseSha, {
      root: deps.worktreesRoot,
      exec,
    });
    await writeHsTest(worktree, deps.env.python, exec);
    return { worktree, base: night.baseSha };
  }

  async function ask<T>(
    context: StepContext,
    worktree: string,
    step: keyof typeof TIRION_TIMEOUT_SEC,
    prompt: PromptName,
    schema: SchemaName,
    values: Record<string, string>,
  ): Promise<T> {
    const { bug, nightId, ledger, log } = context;
    const sessionId = sessionFor(nightId, bug.id, step === "triage" ? "triage" : undefined);
    const result = await tirion<T>({
      cwd: worktree,
      sessionId,
      prompt: buildPrompt(prompt, { project: deps.config.upstream, ...values }),
      schemaPath: schemaPath(schema),
      timeoutSec: TIRION_TIMEOUT_SEC[step],
      // A reproduction is checked by the Verifier running it, so an `incomplete` run's valid answer
      // is safe to use (D27). A triage verdict is not checked by code, so it is never taken that way.
      acceptIncomplete: step !== "triage",
      log: (message) => log(message, bug.id),
      onLaunch: (launch) => {
        recordTirionRun(ledger, nightId, {
          bugId: bug.id,
          step,
          sessionId,
          exitCode: launch.exitCode,
          exitClassification: launch.exitClassification,
          costUsdMicros: launch.costUsdMicros,
          permissionDecisions: launch.permissionDecisions,
        });
        log(
          `tirion ${step} session ${sessionId}: ${launch.exitClassification}, ` +
            `${launch.permissionDecisions} permission decision(s), est. ${formatUsd(launch.costUsdMicros)}`,
          bug.id,
        );
      },
    });
    return result.answer;
  }

  const report = (context: StepContext) => ({
    title: context.bug.title,
    body: context.bug.body ?? "",
    url: context.bug.url ?? "",
  });

  const triage: StepFn = async (context) => {
    const { worktree } = await prepare(context);
    const verdict = await ask<TriageVerdict>(context, worktree, "triage", "triage", "triage", report(context));
    if (verdict.kind !== "bug") {
      const question = verdict.question?.trim() ? ` (ask: ${verdict.question.trim()})` : "";
      return { stop: `triage: ${verdict.kind}: ${verdict.reason}${question}` };
    }
    return { data: { triage: { ...verdict } } };
  };

  const reproduce: StepFn = async (context) => {
    const { worktree } = await prepare(context);
    const testPath = reproTestPath(deps.config, context.bug.id);
    const repro = await ask<Reproduction>(context, worktree, "reproduce", "reproduce", "reproduce", {
      ...report(context),
      testPath,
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
    // Retries already spent survive a restart: each is a `verify` launch in the ledger that ended
    // successfully, or as `incomplete`, whose answer may have been used (D27).
    const retriesUsed = listTirionRuns(context.ledger, context.nightId, context.bug.id).filter(
      (run) => run.step === "verify" && (run.exitCode === 0 || run.exitClassification === INCOMPLETE),
    ).length;
    const outcome = await verifyReproduction({
      ledger: context.ledger,
      nightId: context.nightId,
      bugId: context.bug.id,
      worktree,
      base,
      expectedPath,
      first,
      retriesUsed,
      exec,
      runTests: deps.runTests,
      check: deps.check,
      log: (message) => context.log(message, context.bug.id),
      retry: (reason) =>
        ask<Reproduction>(context, worktree, "verify", "retry", "reproduce", {
          reason,
          testPath: expectedPath,
          testId: first.testId,
        }),
    });
    if (!outcome.accepted) {
      return { stop: `verify: ${outcome.reason}` };
    }
    const data: JsonObject = {
      repro: { ...outcome.repro },
      testPath: expectedPath,
      frozenTestSha: outcome.sha256,
      testCommit: outcome.commit,
    };
    return { data };
  };

  const notBuilt: StepFn = async () => ({ stop: NOT_BUILT });
  return { triage, reproduce, verify, locate: notBuilt, fix: notBuilt, publish: notBuilt };
}
