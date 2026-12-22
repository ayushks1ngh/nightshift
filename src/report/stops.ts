import { countOutsideErrors, type Bug, type Ledger } from "../ledger/index.js";

/** Stopped bugs that share a reason. */
export interface StopGroup {
  reason: string;
  bugs: Bug[];
}

const TRIAGE: Readonly<Record<string, string>> = {
  not_bug: "Triage: not a bug",
  needs_info: "Triage: the report needs more information",
  out_of_scope: "Triage: out of scope",
  suspicious: "Triage: a suspicious report",
};

/** The start of a stop reason, as the steps and the gate lane write it, and its group. */
const GROUPS: readonly (readonly [RegExp, string])[] = [
  [/^verify:/, "The reproduction was not verified"],
  [/^locate:/, "The search for the commit could not start"],
  [/^fix:/, "No fix passed the checks"],
  [/^Skeptic found a regression/, "The Skeptic found a regression"],
  [/^challenge:/, "The Skeptic's challenge could not start"],
  [/^gate failed \d+ times/, "The gate failed too many times"],
  [/^(CI timed out|SonarQube timed out|gate timed out)/, "CI or SonarQube timed out"],
  [/^gate:/, "The gate could not be checked"],
];

/** The group a stopped bug belongs to, from its reason and its outside errors in the ledger. */
export function stopGroup(ledger: Ledger, bug: Bug): string {
  const reason = bug.stopReason ?? "";
  const outside = (kind: "baseline" | "stopped") => countOutsideErrors(ledger, bug.nightId, kind, bug.id) > 0;
  if (outside("baseline")) {
    return "The full suite could not run at the base (an outside error)";
  }
  const kind = /^triage: ([a-z_]+):/.exec(reason)?.[1];
  if (kind !== undefined) {
    return TRIAGE[kind] ?? "Triage: another reason";
  }
  const known = GROUPS.find(([start]) => start.test(reason))?.[1];
  if (known !== undefined) {
    return known;
  }
  return outside("stopped") ? "An outside error that did not go away" : "An error in the crew's own run";
}

/** The stopped bugs by reason, the largest group first. */
export function groupStops(ledger: Ledger, bugs: readonly Bug[]): StopGroup[] {
  const groups = new Map<string, Bug[]>();
  for (const bug of bugs.filter((b) => b.state === "stopped")) {
    const reason = stopGroup(ledger, bug);
    groups.set(reason, [...(groups.get(reason) ?? []), bug]);
  }
  return [...groups].map(([reason, stopped]) => ({ reason, bugs: stopped })).sort((a, b) => b.bugs.length - a.bugs.length);
}
