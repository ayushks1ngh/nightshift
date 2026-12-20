import { describe, expect, it } from "vitest";
import { canMove, MAX_GATE_ROUNDS, STATES, whyNot, type BugState } from "../src/bug/states.js";

describe("canMove", () => {
  it.each<[BugState, BugState]>([
    ["queued", "triaged"],
    ["triaged", "reproduced"],
    ["reproduced", "verified"],
    ["verified", "located"],
    ["verified", "fixed"],
    ["located", "fixed"],
    ["fixed", "pr_open"],
    ["pr_open", "gate_passed"],
    ["pr_open", "gate_failed"],
    ["gate_passed", "ready_for_review"],
    ["gate_failed", "fixed"],
  ])("allows %s -> %s", (from, to) => {
    expect(canMove(from, to)).toBe(true);
  });

  it.each<[BugState, BugState]>([
    ["queued", "reproduced"],
    ["triaged", "triaged"],
    ["reproduced", "triaged"],
    ["verified", "pr_open"],
    ["fixed", "located"],
    ["pr_open", "ready_for_review"],
    ["gate_failed", "pr_open"],
    ["ready_for_review", "queued"],
    ["stopped", "queued"],
  ])("refuses %s -> %s", (from, to) => {
    expect(canMove(from, to)).toBe(false);
    expect(whyNot(from, to)).toBe(`${to} does not follow ${from}`);
  });

  it("lets a failed gate go back to fixed at most 3 times", () => {
    expect(canMove("gate_failed", "fixed", { gateRounds: MAX_GATE_ROUNDS - 1 })).toBe(true);
    expect(canMove("gate_failed", "fixed", { gateRounds: MAX_GATE_ROUNDS })).toBe(false);
    expect(whyNot("gate_failed", "fixed", { gateRounds: 3 })).toBe("the gate already failed 3 times");
  });

  it("lets every unfinished state stop with a reason", () => {
    const open = STATES.filter((s) => s !== "ready_for_review" && s !== "stopped");
    expect(open).toHaveLength(9);
    for (const from of open) {
      expect(canMove(from, "stopped", { reason: "timed out" })).toBe(true);
    }
  });

  it("needs a reason to stop", () => {
    expect(whyNot("queued", "stopped")).toBe("stopping needs a reason");
    expect(canMove("queued", "stopped", { reason: "   " })).toBe(false);
  });

  it("never moves out of a final state, even to stopped", () => {
    expect(whyNot("ready_for_review", "stopped", { reason: "x" })).toBe("ready_for_review is final");
    expect(whyNot("stopped", "stopped", { reason: "x" })).toBe("stopped is final");
  });
});
