import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  runOmegaDurableTaskEpoch,
  SqliteOmegaDurableTaskJournalStore,
  type JsonValue,
  type OmegaDurableTaskJournalStore,
} from "@future-agi/omega-core";

/** The default journal path, relative to the working directory. */
export const DEFAULT_JOURNAL_PATH = ".omega/journal.sqlite";

export type Journal = OmegaDurableTaskJournalStore;

/** Omega's claim lease when an effect sets none. */
export const OMEGA_DEFAULT_CLAIM_LEASE_MS = 10 * 60_000;

export interface EffectContext {
  /**
   * `<taskId>/<stepId>`: the same on every attempt, including retries after a failure. Pass it to the
   * outside system where it takes one, so a retry can find what an earlier attempt did.
   */
  idempotencyKey: string;
}

export interface Effect {
  /** Groups the effects of one piece of work, such as `<night id>/<bug id>`. */
  taskId: string;
  /** Names the effect within the task, such as `open-pr`. */
  stepId: string;
  /** Does the outside effect and returns what to remember about it. Runs at most once after it succeeds. */
  handler: (context: EffectContext) => Promise<JsonValue> | JsonValue;
  /** How long a started effect blocks another run from starting it again. Omega's default is 10 minutes. */
  claimLeaseMs?: number;
}

export interface EffectResult {
  result: JsonValue;
  /** True when the result came from the journal and the handler did not run. */
  replayed: boolean;
}

/**
 * An earlier attempt's claim on the effect is still held (the crew died mid-effect): the effect did
 * not run and may run after `until`. The caller should defer, not give up (D18).
 */
export class EffectClaimedError extends Error {
  constructor(
    message: string,
    /** When the claim lease ends, as an ISO time. */
    readonly until: string,
  ) {
    super(message);
    this.name = "EffectClaimedError";
  }
}

// Omega's refusal: "Step <id> is claimed by another driver until <ISO time>; it was not executed. ..."
const CLAIMED = /is claimed by another driver(?: until (\S+?))?;/;

export async function openJournal(path: string = DEFAULT_JOURNAL_PATH): Promise<SqliteOmegaDurableTaskJournalStore> {
  mkdirSync(dirname(path), { recursive: true });
  return SqliteOmegaDurableTaskJournalStore.open(path);
}

/**
 * Runs an outside effect once. After it succeeds, running it again returns the journaled result
 * without calling the handler, so a crash right after a push or "open PR" never repeats it.
 * A failed attempt can be run again: Omega never restarts a failed step in the same epoch, so each
 * retry gets the next epoch (`<stepId>`, `<stepId>#2`, ...).
 */
export async function runEffectOnce(journal: Journal, effect: Effect): Promise<EffectResult> {
  const failed = await journal.list({ taskId: effect.taskId, stepId: effect.stepId, status: "failed" });
  const idempotencyKey = `${effect.taskId}/${effect.stepId}`;
  // Omega keeps only the handler's message; the error itself goes on as the cause, so the night can
  // tell an outside error (D43).
  let thrown: unknown;
  const receipt = await runOmegaDurableTaskEpoch({
    taskId: effect.taskId,
    epochId: failed.length === 0 ? effect.stepId : `${effect.stepId}#${failed.length + 1}`,
    journal,
    ...(effect.claimLeaseMs === undefined ? {} : { claimLeaseMs: effect.claimLeaseMs }),
    steps: [
      {
        stepId: effect.stepId,
        stepKind: "activity",
        handler: async () => {
          try {
            return { result: await effect.handler({ idempotencyKey }) };
          } catch (error) {
            thrown = error;
            throw error;
          }
        },
      },
    ],
  });
  const step = receipt.steps[0];
  if (receipt.status !== "succeeded" || step === undefined || step.status !== "succeeded") {
    const why = step?.error ?? receipt.summary;
    const message = `effect ${effect.stepId} of ${effect.taskId} failed: ${why}`;
    const claimed = CLAIMED.exec(why);
    if (claimed !== null) {
      const lease = effect.claimLeaseMs ?? OMEGA_DEFAULT_CLAIM_LEASE_MS;
      throw new EffectClaimedError(message, claimed[1] ?? new Date(Date.now() + lease).toISOString());
    }
    throw new Error(message, thrown === undefined ? undefined : { cause: thrown });
  }
  return { result: step.result ?? null, replayed: step.replayed };
}
