import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { BugInput } from "./ledger/index.js";
import { STEP_NAMES, type StepFn, type StepFns, type StepName } from "./omega/bug-workflow.js";
import { runEffectOnce, type Journal } from "./omega/effects.js";

/** The demo's base commit: there is no real repository behind it. */
export const DEMO_BASE_SHA = "demo";

/** The journal step id of the demo's fake PR. */
export const DEMO_PR_STEP = "open-pr";
const DONE = "done:";

/** `demo-1` ... `demo-n`. */
export function demoBugs(n: number): BugInput[] {
  return Array.from({ length: n }, (_, i) => ({ id: `demo-${i + 1}`, title: `Demo bug ${i + 1}` }));
}

/**
 * Keeps one journal record per finished run of a demo step, each under its own key, so a step that
 * runs twice leaves two records. `npm run demo:plug` counts them to show nothing finished ran again.
 */
export async function recordStepDone(journal: Journal, nightId: string, bugId: string, step: StepName): Promise<void> {
  const taskId = `${nightId}/${bugId}`;
  await journal.save({
    taskId,
    epochId: "demo-steps",
    stepId: `${DONE}${step}`,
    idempotencyKey: `${taskId}/${DONE}${step}/${randomUUID()}`,
    stepKind: "compute",
    status: "succeeded",
  });
}

/** How many times the demo step finished for the bug, from the journal. */
export async function countStepDone(journal: Journal, nightId: string, bugId: string, step: StepName): Promise<number> {
  return (await journal.list({ taskId: `${nightId}/${bugId}`, stepId: `${DONE}${step}`, status: "succeeded" })).length;
}

/** How many fake PRs the journal says were opened for the bug. */
export async function countDemoPrs(journal: Journal, nightId: string, bugId: string): Promise<number> {
  return (await journal.list({ taskId: `${nightId}/${bugId}`, stepId: DEMO_PR_STEP, status: "succeeded" })).length;
}

/**
 * Fake steps that wait `delayMs` and succeed, each keeping a record of its finished run in the
 * journal. `publish` opens a fake PR through the journal.
 */
export function demoSteps(delayMs: number): StepFns {
  const wait =
    (name: StepName): StepFn =>
    async ({ nightId, bug, journal }) => {
      await sleep(delayMs);
      await recordStepDone(journal, nightId, bug.id, name);
      return { data: {} };
    };
  const publish: StepFn = async ({ nightId, bug, journal, log }) => {
    await sleep(delayMs);
    const { result, replayed } = await runEffectOnce(journal, {
      taskId: `${nightId}/${bug.id}`,
      stepId: DEMO_PR_STEP,
      handler: ({ idempotencyKey }) => ({ pr: `fake PR for ${bug.id}`, idempotencyKey }),
    });
    log(`${replayed ? "fake PR already open" : "opened a fake PR"} (${JSON.stringify(result)})`, bug.id);
    await recordStepDone(journal, nightId, bug.id, "publish");
    return { data: { pr: result } };
  };
  const entries = STEP_NAMES.map((name): [StepName, StepFn] => [name, name === "publish" ? publish : wait(name)]);
  return Object.fromEntries(entries) as Record<StepName, StepFn>;
}
