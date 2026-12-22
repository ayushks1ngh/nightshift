import { MAX_GATE_ROUNDS } from "../bug/states.js";
import { createComment, jobLog, prComments, runJobs, workflowRuns, type GitHub, type WorkflowRun } from "../github/api.js";
import { earlierBugsIn, getBug, getNote, listEvents, moveBug, recordOutsideError, setNote, unfinishedBugs, type Bug } from "../ledger/index.js";
import type { CrewMemory } from "../memory/crew-memory.js";
import type { Lesson } from "../memory/lessons.js";
import { outsideError, withRetry } from "../net/retry.js";
import type { Clock } from "../log.js";
import type { GateContext, GatePass } from "../night-runner.js";
import { EffectClaimedError, runEffectOnce } from "../omega/effects.js";
import { EFFECT_LEASE_MS } from "../roles/publisher.js";
import { gateStatus, newCoverage, newIssueRules, newIssues, pullRequestAnalyses, type GateCondition, type Sonar } from "../sonar/api.js";
import { tail } from "../target/exec.js";

/** The fork's CI workflow that runs the tests and the SonarQube scan. */
export const CI_WORKFLOW = "hindsight-ci";
/** How long CI may take after a push before the bug stops. */
export const CI_LIMIT_MS = 40 * 60_000;
/** How long SonarQube may take, after CI passed, to analyse the PR's head. */
export const SONAR_LIMIT_MS = 15 * 60_000;
const LOG_LINES = 80;
const MAX_ISSUES = 30;

export interface GateDeps {
  github: GitHub;
  sonar: Sonar;
  now?: Clock;
  claimLeaseMs?: number;
  /** Keeps the rules a fix broke as lessons for the Fixer (D59). */
  memory?: CrewMemory;
}

/** The note kept once CI passed for a head commit: when, and the CI run's start (to date the analysis). */
interface CiPassed {
  sha: string;
  at: string;
  runStartedAt: string;
}

/** The `gate_result` note: what SonarQube said about a head commit, for the morning report. */
export interface GateResult {
  sha: string;
  status: "OK" | "ERROR";
  /** The new-code coverage in percent, as SonarQube gave it with the gate; unset when it gave none. */
  newCoverage?: string;
}

function keepResult(context: GateContext, bug: Bug, sha: string, status: GateResult["status"], conditions: readonly GateCondition[]): void {
  const newCoverage = conditions.find((c) => c.metricKey === "new_coverage")?.actualValue;
  const result: GateResult = { sha, status, ...(newCoverage === undefined ? {} : { newCoverage }) };
  setNote(context.ledger, context.nightId, bug.id, "gate_result", result);
}

const GATE_STATES = ["pr_open", "gate_passed"] as const;

/**
 * The gate lane: one non-blocking look at every bug at `pr_open` or `gate_passed`, this night's and
 * then those still waiting from earlier nights of the target (D48). An earlier night's bug is checked
 * and moved in its own night, so its notes, events, comment marker and journal keys stay its own.
 */
export function gateLane(deps: GateDeps): GatePass {
  return async (context) => {
    const waiting = (bug: Bug) => (GATE_STATES as readonly string[]).includes(bug.state);
    const bugs = [...unfinishedBugs(context.ledger, context.nightId).filter(waiting), ...earlierBugsIn(context.ledger, context.nightId, GATE_STATES)];
    for (const bug of bugs) {
      const own = bug.nightId === context.nightId ? context : { ...context, nightId: bug.nightId };
      try {
        await (bug.state === "pr_open" ? checkPr(deps, own, bug, context.nightId) : finishPassed(deps, own, bug));
      } catch (error) {
        handleError(deps, own, bug, error as Error);
      }
    }
  };
}

const nowOf = (deps: GateDeps) => (deps.now ?? (() => new Date()))();
const round = (bug: Bug) => bug.gateRounds + 1;

// When the bug last moved to `pr_open`: the start of this round's wait for CI.
function prOpenedAt(context: GateContext, bugId: string): number {
  const moves = listEvents(context.ledger, context.nightId).filter((e) => e.bugId === bugId && e.to === "pr_open");
  return Date.parse(moves.at(-1)?.at ?? new Date(0).toISOString());
}

function stop(context: GateContext, bug: Bug, reason: string): void {
  context.log(`gate: stopping: ${reason}`, bug.id);
  moveBug(context.ledger, context.nightId, bug.id, "stopped", reason);
}

/**
 * An API call that failed: logged, and the bug waits for the next pass, unless the round's time
 * limits (CI and SonarQube together) have run out, so a dead API cannot keep the night open forever.
 */
function handleError(deps: GateDeps, context: GateContext, bug: Bug, error: Error): void {
  context.log(`gate: check failed: ${error.message}`, bug.id);
  if (outsideError(error) !== undefined) {
    recordOutsideError(context.ledger, context.nightId, "gate", error.message, bug.id);
  }
  const current = getBug(context.ledger, context.nightId, bug.id);
  const expired = nowOf(deps).getTime() - prOpenedAt(context, bug.id) > CI_LIMIT_MS + SONAR_LIMIT_MS;
  if (current === undefined || !expired) {
    return;
  }
  if (current.state === "pr_open") {
    stop(context, current, `gate timed out: ${error.message}`);
  } else if (current.state === "gate_passed") {
    // The gate did pass; only the comment is missing, and it must not keep the night open.
    context.log("gate: giving up on the gate comment; the PR is ready for review without it", bug.id);
    moveBug(context.ledger, context.nightId, bug.id, "ready_for_review");
  }
}

// `tonight` is the night that is running: what an earlier night's PR teaches is learned tonight.
async function checkPr(deps: GateDeps, context: GateContext, bug: Bug, tonight: string): Promise<void> {
  const sha = getNote<string>(context.ledger, context.nightId, bug.id, "head_sha");
  if (sha === undefined || bug.prNumber === undefined) {
    stop(context, bug, "gate: no PR number or head commit was recorded");
    return;
  }
  const now = nowOf(deps).getTime();
  const run = (await workflowRuns(deps.github, sha)).find((r) => r.name === CI_WORKFLOW && r.headSha === sha);
  if (run === undefined || run.status !== "completed") {
    if (now - prOpenedAt(context, bug.id) > CI_LIMIT_MS) {
      stop(context, bug, "CI timed out");
    }
    return;
  }
  if (run.conclusion !== "success") {
    await fail(context, bug, await ciFindings(deps.github, run));
    return;
  }
  let passed = getNote<CiPassed>(context.ledger, context.nightId, bug.id, "ci_passed");
  if (passed?.sha !== sha) {
    passed = { sha, at: new Date(now).toISOString(), runStartedAt: run.startedAt };
    setNote(context.ledger, context.nightId, bug.id, "ci_passed", passed);
    context.log(`gate: CI passed for ${sha.slice(0, 12)}; waiting for SonarQube`, bug.id);
  }
  const sonarExpired = now - Date.parse(passed.at) > SONAR_LIMIT_MS;
  if (!(await analysedHead(deps.sonar, bug.prNumber, passed))) {
    if (sonarExpired) {
      stop(context, bug, "SonarQube timed out: no analysis of the PR's head commit");
    }
    return;
  }
  const gate = await gateStatus(deps.sonar, bug.prNumber);
  if (gate.status === "OK") {
    keepResult(context, bug, sha, "OK", gate.conditions);
    moveBug(context.ledger, context.nightId, bug.id, "gate_passed", `quality gate OK for ${sha.slice(0, 12)}`);
    context.log(`gate: quality gate passed for PR ${bug.prNumber}`, bug.id);
    await finishPassed(deps, context, getBug(context.ledger, context.nightId, bug.id) as Bug);
  } else if (gate.status === "ERROR") {
    keepResult(context, bug, sha, "ERROR", gate.conditions);
    const { prNumber } = bug;
    const findings = await sonarFindings(deps.sonar, prNumber, gate.conditions);
    await deps.memory?.record(
      { ledger: context.ledger, nightId: tonight, bugId: bug.id, log: (message) => context.log(message, bug.id) },
      { role: "fixer", observation: `${bug.nightId}/${bug.id}/gate#${round(bug)}`, lessons: () => gateLessons(deps.sonar, prNumber, gate.conditions) },
    );
    await fail(context, bug, findings);
  } else if (sonarExpired) {
    stop(context, bug, `SonarQube timed out: the quality gate is still ${gate.status}`);
  }
}

/**
 * Whether SonarQube's latest analysis of the PR is of this head: by its commit, or, since a
 * `pull_request` run may analyse GitHub's merge commit instead, by being dated after the CI run
 * that passed for this head started.
 */
async function analysedHead(sonar: Sonar, prNumber: number, passed: CiPassed): Promise<boolean> {
  const analysis = (await pullRequestAnalyses(sonar)).find((a) => a.key === String(prNumber));
  if (analysis === undefined) {
    return false;
  }
  if (analysis.commitSha === passed.sha) {
    return true;
  }
  return analysis.analysisDate !== undefined && Date.parse(analysis.analysisDate) >= Date.parse(passed.runStartedAt);
}

/** Records the findings, moves the bug to `gate_failed`, and stops it after the last round. */
async function fail(context: GateContext, bug: Bug, findings: string): Promise<void> {
  const r = round(bug);
  setNote(context.ledger, context.nightId, bug.id, "gate_findings", { round: r, findings });
  const summary = findings.split("\n")[0] as string;
  moveBug(context.ledger, context.nightId, bug.id, "gate_failed", summary);
  context.log(`gate: round ${r} failed: ${summary}`, bug.id);
  if (r >= MAX_GATE_ROUNDS) {
    stop(context, getBug(context.ledger, context.nightId, bug.id) as Bug, `gate failed ${MAX_GATE_ROUNDS} times`);
  }
}

const NOT_FAILED = new Set(["success", "skipped", "neutral"]);

/** The failed job's name and the last lines of its log. */
export async function ciFindings(gh: GitHub, run: WorkflowRun): Promise<string> {
  const jobs = await runJobs(gh, run.id);
  const job = jobs.find((j) => j.conclusion !== null && !NOT_FAILED.has(j.conclusion));
  if (job === undefined) {
    return `CI failed: the ${CI_WORKFLOW} run ended ${run.conclusion ?? "without a conclusion"}, with no failed job`;
  }
  let log: string;
  try {
    log = tail(await jobLog(gh, job.id), LOG_LINES);
  } catch (error) {
    log = `(the log could not be read: ${(error as Error).message})`;
  }
  return `CI failed: job "${job.name}" ended ${job.conclusion}. The last ${LOG_LINES} lines of its log:\n${log}`;
}

const COMPARATOR: Readonly<Record<string, string>> = { LT: "at least", GT: "at most" };

function describeCondition(c: GateCondition): string {
  const need = c.errorThreshold === undefined ? "" : ` (must be ${COMPARATOR[c.comparator ?? ""] ?? c.comparator ?? ""} ${c.errorThreshold})`;
  return `${c.metricKey}: ${c.actualValue ?? "no value"}${need}`;
}

/** The failed conditions, the new issues, and the new-code coverage when SonarQube has it. */
export async function sonarFindings(sonar: Sonar, prNumber: number, conditions: readonly GateCondition[]): Promise<string> {
  const failed = conditions.filter((c) => c.status === "ERROR");
  const lines = [
    `SonarQube quality gate failed: ${failed.map((c) => c.metricKey).join(", ") || "ERROR"}`,
    "Failed conditions:",
    ...failed.map((c) => `- ${describeCondition(c)}`),
  ];
  const issues = await newIssues(sonar, prNumber);
  lines.push(`New issues (${issues.length}):`);
  for (const issue of issues.slice(0, MAX_ISSUES)) {
    const file = issue.component.slice(issue.component.indexOf(":") + 1);
    const where = issue.line === undefined ? file : `${file}:${issue.line}`;
    lines.push(`- [${issue.rule}] ${[issue.severity, issue.type].filter(Boolean).join(" ")} ${issue.message} (${where})`);
  }
  try {
    const coverage = await newCoverage(sonar, prNumber);
    const parts = Object.entries(coverage).map(([metric, value]) => `${metric} ${value}`);
    if (parts.length > 0) {
      lines.push(`New code coverage: ${parts.join(", ")}`);
    }
  } catch {
    // Coverage detail is extra; the failed conditions already say what is wrong.
  }
  return lines.join("\n");
}

/** The rules the PR's new issues broke, and the failed conditions they do not explain, such as coverage. */
async function gateLessons(sonar: Sonar, prNumber: number, conditions: readonly GateCondition[]): Promise<Lesson[]> {
  // The names are extra: without them, the rule keys come from the call the findings use.
  const rules: { key: string; name?: string }[] = await newIssueRules(sonar, prNumber).catch(async () =>
    [...new Set((await newIssues(sonar, prNumber)).map((issue) => issue.rule))].map((key) => ({ key })),
  );
  const failed = conditions.filter((c) => c.status === "ERROR" && !(c.metricKey === "new_violations" && rules.length > 0));
  return [
    ...failed.map((c): Lesson => ({ kind: "gate_condition", metric: c.metricKey })),
    ...rules.map((rule): Lesson => ({ kind: "sonar_rule", rule: rule.key, ...(rule.name === undefined ? {} : { name: rule.name }) })),
  ];
}

const marker = (context: GateContext, bug: Bug) => `<!-- hindsight-gate ${context.nightId}/${bug.id} -->`;

/** The comment for a passed gate: the result and the conditions table. */
export function passedComment(header: string, round: number, sha: string, conditions: readonly GateCondition[]): string {
  const rows = conditions.map(
    (c) => `| ${c.metricKey} | ${c.status} | ${c.actualValue ?? ""} | ${c.errorThreshold === undefined ? "" : `${COMPARATOR[c.comparator ?? ""] ?? c.comparator ?? ""} ${c.errorThreshold}`} |`,
  );
  return [
    header,
    `**Hindsight: the SonarQube quality gate passed** (round ${round}, commit \`${sha.slice(0, 12)}\`), and CI is green.`,
    "",
    "| Condition | Status | Actual | Required |",
    "|---|---|---|---|",
    ...(rows.length === 0 ? ["| (no conditions reported) | OK | | |"] : rows),
    "",
    "This PR is ready for review by a person. Hindsight never merges.",
  ].join("\n");
}

/**
 * For a bug at `gate_passed`: posts one comment with the gate result through the journal (skipped
 * when a comment with our marker is already there), then moves the bug to `ready_for_review`. A
 * transient failure is tried again inside the same effect, looking for the comment again first.
 */
async function finishPassed(deps: GateDeps, context: GateContext, bug: Bug): Promise<void> {
  const prNumber = bug.prNumber as number;
  const sha = getNote<string>(context.ledger, context.nightId, bug.id, "head_sha") ?? "";
  try {
    await runEffectOnce(context.journal, {
      taskId: `${context.nightId}/${bug.id}`,
      stepId: "gate-comment",
      claimLeaseMs: deps.claimLeaseMs ?? EFFECT_LEASE_MS,
      handler: () =>
        withRetry(
          `GitHub: commenting on PR ${prNumber}`,
          async () => {
            const header = marker(context, bug);
            if ((await prComments(deps.github, prNumber)).some((body) => body.includes(header))) {
              return { posted: false };
            }
            const gate = await gateStatus(deps.sonar, prNumber);
            await createComment(deps.github, prNumber, passedComment(header, round(bug), sha, gate.conditions));
            return { posted: true };
          },
          deps.github.retry,
        ),
    });
  } catch (error) {
    if (error instanceof EffectClaimedError) {
      context.log(`gate: the comment is claimed by an earlier attempt until ${error.until}; trying again later`, bug.id);
      return;
    }
    throw error;
  }
  moveBug(context.ledger, context.nightId, bug.id, "ready_for_review");
  context.log(`gate: PR ${prNumber} is ready for review`, bug.id);
}
