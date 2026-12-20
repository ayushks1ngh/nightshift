import { setTimeout as sleep } from "node:timers/promises";
import type { BugInput } from "./ledger/index.js";
import { STEP_NAMES, type StepFn, type StepFns, type StepName } from "./omega/bug-workflow.js";
import { runEffectOnce } from "./omega/effects.js";

/** The demo's base commit: there is no real repository behind it. */
export const DEMO_BASE_SHA = "demo";

/** `demo-1` ... `demo-n`. */
export function demoBugs(n: number): BugInput[] {
  return Array.from({ length: n }, (_, i) => ({ id: `demo-${i + 1}`, title: `Demo bug ${i + 1}` }));
}

/** Fake steps that wait `delayMs` and succeed. `publish` opens a fake PR through the journal. */
export function demoSteps(delayMs: number): StepFns {
  const wait: StepFn = async () => {
    await sleep(delayMs);
    return { data: {} };
  };
  const publish: StepFn = async ({ nightId, bug, journal, log }) => {
    await sleep(delayMs);
    const { result, replayed } = await runEffectOnce(journal, {
      taskId: `${nightId}/${bug.id}`,
      stepId: "open-pr",
      handler: ({ idempotencyKey }) => ({ pr: `fake PR for ${bug.id}`, idempotencyKey }),
    });
    log(`${replayed ? "fake PR already open" : "opened a fake PR"} (${JSON.stringify(result)})`, bug.id);
    return { data: { pr: result } };
  };
  const entries = STEP_NAMES.map((name): [StepName, StepFn] => [name, name === "publish" ? publish : wait]);
  return Object.fromEntries(entries) as Record<StepName, StepFn>;
}
