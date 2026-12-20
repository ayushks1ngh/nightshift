/** A bug's states, in the order of its journey (ARCHITECTURE.md section 3). */
export const STATES = [
  "queued",
  "triaged",
  "reproduced",
  "verified",
  "located",
  "fixed",
  "pr_open",
  "gate_passed",
  "gate_failed",
  "ready_for_review",
  "stopped",
] as const;

export type BugState = (typeof STATES)[number];

/** How many times a failed gate may send a bug back to `fixed`. */
export const MAX_GATE_ROUNDS = 3;

/** States the work lane still has to move forward; later states belong to the gate lane. */
export const WORK_LANE_STATES: readonly BugState[] = ["queued", "triaged", "reproduced", "verified", "located", "fixed"];

/** States a bug never leaves. */
export const FINAL_STATES: readonly BugState[] = ["ready_for_review", "stopped"];

const NEXT: Readonly<Record<BugState, readonly BugState[]>> = {
  queued: ["triaged"],
  triaged: ["reproduced"],
  reproduced: ["verified"],
  // `located` is skipped when the bug is not a regression.
  verified: ["located", "fixed"],
  located: ["fixed"],
  fixed: ["pr_open"],
  pr_open: ["gate_passed", "gate_failed"],
  gate_passed: ["ready_for_review"],
  gate_failed: ["fixed"],
  ready_for_review: [],
  stopped: [],
};

export interface MoveContext {
  /** How many times the bug has already gone from `gate_failed` back to `fixed`. */
  gateRounds?: number;
  /** Why the bug stops; required for `stopped`. */
  reason?: string;
}

/** Returns why a move is not allowed, or undefined when it is. */
export function whyNot(from: BugState, to: BugState, context: MoveContext = {}): string | undefined {
  if (to === "stopped") {
    if (FINAL_STATES.includes(from)) {
      return `${from} is final`;
    }
    return context.reason?.trim() ? undefined : "stopping needs a reason";
  }
  if (!NEXT[from].includes(to)) {
    return `${to} does not follow ${from}`;
  }
  if (from === "gate_failed" && (context.gateRounds ?? 0) >= MAX_GATE_ROUNDS) {
    return `the gate already failed ${MAX_GATE_ROUNDS} times`;
  }
  return undefined;
}

/** True when a bug may move from `from` to `to`. Pure: the caller supplies the gate rounds and reason. */
export function canMove(from: BugState, to: BugState, context: MoveContext = {}): boolean {
  return whyNot(from, to, context) === undefined;
}
