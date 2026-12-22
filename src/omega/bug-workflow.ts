import {
  AgentWorkflowRunner,
  defineWorkflow,
  inputStep,
  OmegaRuntime,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStreamEvent,
  type JsonObject,
  type ToolDefinition,
} from "@future-agi/omega-core";
import type { BugState } from "../bug/states.js";
import { deferBug, getBug, loadCheckpoint, moveBug, saveCheckpoint, type Bug, type BugInput, type Ledger } from "../ledger/index.js";
import { outsideError } from "../net/retry.js";
import type { RunLog } from "../run-log.js";
import { QuotaExhaustedError } from "../tirion/quota.js";
import { EffectClaimedError, type Journal } from "./effects.js";

/** The work lane's steps, in order. */
export const STEP_NAMES = ["triage", "reproduce", "verify", "locate", "fix", "challenge", "publish"] as const;
export type StepName = (typeof STEP_NAMES)[number];

/** The state a bug reaches when each step succeeds. The Skeptic's challenge keeps a fixed bug `fixed`. */
export const STATE_AFTER: Readonly<Record<StepName, BugState>> = {
  triage: "triaged",
  reproduce: "reproduced",
  verify: "verified",
  locate: "located",
  fix: "fixed",
  challenge: "fixed",
  publish: "pr_open",
};

/**
 * What a step returns. `stop` ends the bug's workflow with that reason. Otherwise `data` is passed to
 * the next step, and `skipped` keeps the bug in its current state (the Locator, when the bug is
 * not a regression).
 */
export type StepResult = { stop: string } | { data?: JsonObject; skipped?: boolean };

export interface StepContext {
  nightId: string;
  bug: BugInput;
  /** The previous step's `data`; for the first step, the workflow input `{ bugId }`. */
  previous: JsonObject;
  /** For outside effects through `runEffectOnce`. */
  journal: Journal;
  /** The night ledger, for what a step records beyond the bug's state (frozen test, Tirion runs). */
  ledger: Ledger;
  log: RunLog;
}

export type StepFn = (context: StepContext) => Promise<StepResult>;
export type StepFns = Readonly<Record<StepName, StepFn>>;

export interface BugRunDeps {
  ledger: Ledger;
  journal: Journal;
  nightId: string;
  steps: StepFns;
  log: RunLog;
}

/**
 * Where a step's `QuotaExhaustedError`, or an outside error (D43), is kept while Omega turns it into a
 * failed workflow, so the caller gets the error itself back: the night pauses for the quota, and
 * tells an outside error from its own.
 */
export interface QuotaBox {
  error?: QuotaExhaustedError;
  outside?: unknown;
}

const WORKFLOW_ID = "hindsight-bug";
const ANY_OBJECT = { type: "object", additionalProperties: true };

/** Builds the Omega workflow for one bug: input, the seven steps, output. */
export function buildBugWorkflow(
  deps: BugRunDeps,
  bug: BugInput,
  box: QuotaBox = {},
): { workflow: AgentWorkflow; tools: ToolDefinition[] } {
  const steps = STEP_NAMES.map((name, i) =>
    toolStep(name, stepTool(deps, bug, name, box), { inputFrom: i === 0 ? "input" : `nodes.${STEP_NAMES[i - 1]}.content` }),
  );
  const edges = [workflowEdge("input", STEP_NAMES[0])];
  STEP_NAMES.forEach((name, i) => {
    const next = STEP_NAMES[i + 1];
    if (next === undefined) {
      edges.push(workflowEdge(name, "output"));
      return;
    }
    // A stopped bug skips straight to the output.
    edges.push(workflowEdge(name, next, { condition: { path: "output.content.stopped", exists: false } }));
    edges.push(workflowEdge(name, "output", { kind: "fallback" }));
  });
  const defined = defineWorkflow({
    id: WORKFLOW_ID,
    name: "Hindsight bug",
    steps: [inputStep("input"), ...steps, outputStep("output")],
    edges,
  });
  return { workflow: defined.workflow, tools: [...defined.tools] };
}

function stepTool(deps: BugRunDeps, bug: BugInput, name: StepName, box: QuotaBox): ToolDefinition {
  return tool({
    name,
    description: `The ${name} step for one bug.`,
    inputSchema: ANY_OBJECT,
    execute: async (input: JsonObject) => {
      // Omega adds the call id to a tool step's input; the step only needs the previous step's data.
      const previous = { ...input };
      delete previous.callId;
      try {
        return await runStep(deps, bug, name, previous);
      } catch (error) {
        if (error instanceof QuotaExhaustedError) {
          box.error = error;
        } else if (outsideError(error) !== undefined) {
          box.outside = error;
        }
        throw error;
      }
    },
  });
}

/**
 * Runs one step and records the state it reaches. An effect blocked by an earlier attempt's claim
 * marks the bug deferred until the claim ends, and the error goes on up, so the bug's workflow stops
 * here without the bug being stopped (the night runner retries it later).
 */
async function runStep(deps: BugRunDeps, bug: BugInput, name: StepName, previous: JsonObject): Promise<JsonObject> {
  deps.log(`${name} started`, bug.id);
  let result: StepResult;
  try {
    result = await deps.steps[name]({
      nightId: deps.nightId,
      bug,
      previous,
      journal: deps.journal,
      ledger: deps.ledger,
      log: deps.log,
    });
  } catch (error) {
    if (error instanceof EffectClaimedError) {
      deferBug(deps.ledger, deps.nightId, bug.id, error.until);
    }
    throw error;
  }
  if ("stop" in result) {
    record(deps, bug.id, "stopped", result.stop);
    deps.log(`stopped at ${name}: ${result.stop}`, bug.id);
    return { stopped: result.stop };
  }
  if (result.skipped === true) {
    deps.log(`${name} skipped`, bug.id);
  } else {
    record(deps, bug.id, STATE_AFTER[name]);
    deps.log(`${name} done, now ${STATE_AFTER[name]}`, bug.id);
  }
  return result.data ?? {};
}

// The step that was running at a crash runs again, so recording the state it already reached is a no-op.
function record(deps: BugRunDeps, bugId: string, to: BugState, reason?: string): void {
  if (getBug(deps.ledger, deps.nightId, bugId)?.state !== to) {
    moveBug(deps.ledger, deps.nightId, bugId, to, reason);
  }
}

function runnerFor(deps: BugRunDeps, bug: BugInput, tools: readonly ToolDefinition[]): AgentWorkflowRunner {
  const runtime = new OmegaRuntime();
  for (const definition of tools) {
    runtime.tools.register(definition);
  }
  return new AgentWorkflowRunner({
    runtime,
    // Awaited by the runner, so the checkpoint is stored before the next step starts.
    onEvent: (event: AgentWorkflowStreamEvent) => {
      // A failed checkpoint is never kept: resuming from the one before re-runs the step that failed,
      // which is what a deferred bug needs.
      if (event.kind === "workflow.checkpointed" && event.checkpoint !== undefined && event.checkpoint.phase !== "failed") {
        saveCheckpoint(deps.ledger, deps.nightId, bug.id, event.checkpoint);
      }
    },
  });
}

function finish(deps: BugRunDeps, bug: BugInput, output: AgentWorkflowRunOutput, box: QuotaBox): BugState {
  if (output.status !== "succeeded") {
    // The failed checkpoint is not kept, so the step that hit the quota runs again on resume.
    if (box.error !== undefined) {
      throw box.error;
    }
    if (box.outside !== undefined) {
      throw box.outside;
    }
    const detail = (output.output as { error?: unknown } | null)?.error;
    throw new Error(`workflow ${output.status}${typeof detail === "string" ? `: ${detail}` : ""}`);
  }
  return (getBug(deps.ledger, deps.nightId, bug.id) as { state: BugState }).state;
}

/** True when a failed gate has sent the bug back to the work lane: its workflow is over, and a gate round runs. */
export const inGateRound = (bug: Pick<Bug, "state" | "gateRounds">) =>
  bug.state === "gate_failed" || (bug.state === "fixed" && bug.gateRounds > 0);

/**
 * One gate round for a bug whose PR failed the gate: the fix step (from `gate_failed`), then the
 * publish step (from `fixed`). Which steps run is decided by the bug's state in the ledger, so after
 * a crash the round goes on where it was; both steps are safe to run twice. Returns the bug's state.
 */
export async function runGateRound(deps: BugRunDeps, bug: BugInput): Promise<BugState> {
  const state = () => (getBug(deps.ledger, deps.nightId, bug.id) as Bug).state;
  if (state() === "gate_failed") {
    await runStep(deps, bug, "fix", {});
  }
  if (state() === "fixed") {
    await runStep(deps, bug, "publish", {});
  }
  return state();
}

/** Runs one bug's workflow from the start. Returns the bug's state at the end; throws when a step fails. */
export async function runBug(deps: BugRunDeps, bug: BugInput): Promise<BugState> {
  const box: QuotaBox = {};
  const { workflow, tools } = buildBugWorkflow(deps, bug, box);
  const output = await runnerFor(deps, bug, tools).run(workflow, { input: { bugId: bug.id } });
  return finish(deps, bug, output, box);
}

/**
 * Continues one bug's workflow from its last checkpoint in the ledger: finished steps are not run
 * again, and the step that was running at the crash runs again. Runs from the start when there is
 * no checkpoint.
 */
export async function resumeBug(deps: BugRunDeps, bug: BugInput): Promise<BugState> {
  const checkpoint = loadCheckpoint(deps.ledger, deps.nightId, bug.id) as AgentWorkflowCheckpoint | undefined;
  if (checkpoint === undefined) {
    return runBug(deps, bug);
  }
  const done = checkpoint.completedNodeIds.filter((id) => (STEP_NAMES as readonly string[]).includes(id));
  deps.log(`resuming after ${done.length === 0 ? "no finished steps" : done.join(", ")}`, bug.id);
  const box: QuotaBox = {};
  const { workflow, tools } = buildBugWorkflow(deps, bug, box);
  const output = await runnerFor(deps, bug, tools).resume(
    workflow,
    { input: checkpoint.state.input as JsonObject },
    { checkpoint },
  );
  return finish(deps, bug, output, box);
}
