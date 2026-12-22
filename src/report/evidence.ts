import type { CrossFixHit } from "../bank/cross-fix.js";
import { getBaseline, listBankResults, type Bug, type BugEvent, type Ledger } from "../ledger/index.js";
import type { GateResult } from "../lanes/gate.js";
import type { LocateResult } from "../roles/locator.js";
import { gapIntents, skepticLine, tally, type SkepticNote } from "../roles/skeptic.js";
import { REGRESSION_AREA, STYLE_AREA, type TriageVerdict } from "../roles/steps.js";
import type { Reproduction } from "../roles/verifier.js";
import { getTarget, knownTargets } from "../target/config.js";
import { note, oneLine, reached, type Facts } from "./facts.js";
import { commitLink, html, type HtmlValue } from "./html.js";

/** `yes` only when the ledger shows a check ran and passed; `not_run` when it holds no result. */
export type Mark = "yes" | "no" | "not_run";

/** One line of a proof card's checklist. */
export interface Check {
  mark: Mark;
  what: string;
  detail: HtmlValue;
}

/** The evidence for one bug's pull request, each line decided by code from the ledger. */
export function proofChecks(ledger: Ledger, facts: Facts, bug: Bug): Check[] {
  return [
    failsAtBase(ledger, facts, bug),
    passesWithFix(facts, bug),
    suiteMatches(ledger, facts, bug),
    ...stableOutput(ledger, facts, bug),
    skepticCheck(ledger, facts, bug),
    culprit(ledger, facts, bug),
    alsoFixes(ledger, facts, bug),
    ...gateChecks(ledger, facts, bug),
  ];
}

function failsAtBase(ledger: Ledger, facts: Facts, bug: Bug): Check {
  const what = "The frozen test fails at the base, for the reported reason";
  // A test is frozen only once the Verifier saw it fail with the reported symptom.
  if (bug.testPath === undefined || bug.frozenTestSha === undefined) {
    return { mark: "not_run", what, detail: "no frozen test in the ledger" };
  }
  const repro = note<Reproduction>(ledger, facts.night, bug.id, "repro");
  const symptom = repro?.expectedSymptom === undefined ? "" : html`, with “${oneLine(repro.expectedSymptom)}”`;
  return { mark: "yes", what, detail: html`<code>${bug.testPath}</code>${symptom}` };
}

// The Fixer commits, and the Publisher pushes, only a fix that passed `checkFix`; `fixed` follows it.
const fixAccepted = (facts: Facts, bug: Bug) => bug.frozenTestSha !== undefined && reached(facts, bug.id, "fixed");

function passesWithFix(facts: Facts, bug: Bug): Check {
  const what = "It passes with the fix";
  return fixAccepted(facts, bug)
    ? { mark: "yes", what, detail: "the same test file, unchanged" }
    : { mark: "not_run", what, detail: "no accepted fix in the ledger" };
}

function suiteMatches(ledger: Ledger, facts: Facts, bug: Bug): Check {
  const what = "The full suite matches the baseline";
  if (!fixAccepted(facts, bug)) {
    return { mark: "not_run", what, detail: "no accepted fix in the ledger" };
  }
  const baseline = getBaseline(ledger, facts.night.target, facts.night.baseSha);
  const counts = baseline === undefined ? "" : ` (${baseline.passed} passed and ${baseline.failed} failed at the base)`;
  return { mark: "yes", what, detail: `no new failure, and no fewer passing tests${counts}` };
}

/** Only for a target with a preview style, and run only for its style bugs and regressions (D41, D46). */
function stableOutput(ledger: Ledger, facts: Facts, bug: Bug): Check[] {
  const { target } = facts.night;
  if (!knownTargets().includes(target) || getTarget(target).preview === undefined) {
    return [];
  }
  const what = "Stable output is unchanged, or the fix is behind Preview";
  const area = note<TriageVerdict>(ledger, facts.night, bug.id, "triage")?.area;
  if (area !== STYLE_AREA && area !== REGRESSION_AREA) {
    return [{ mark: "not_run", what, detail: "this check is for style bugs and stable-style regressions only" }];
  }
  if (!fixAccepted(facts, bug)) {
    return [{ mark: "not_run", what, detail: "no accepted fix in the ledger" }];
  }
  const detail =
    area === STYLE_AREA
      ? "the fix is behind Preview; the rest of the suite gives the same results without it"
      : "a regression fix: stable output goes back to what it was for this test, and the rest of the suite is unchanged";
  return [{ mark: "yes", what, detail }];
}

function skepticCheck(ledger: Ledger, facts: Facts, bug: Bug): Check {
  const what = "The Skeptic tried to break the fix, and could not";
  const found = note<SkepticNote>(ledger, facts.night, bug.id, "skeptic");
  const said = skepticLine(found).replace(/^Skeptic: /, "");
  if (found === undefined || found.skipped !== undefined || found.rejected !== undefined) {
    return { mark: "not_run", what, detail: said };
  }
  if (found.done !== true) {
    return { mark: "not_run", what, detail: "the challenge did not finish" };
  }
  const gaps = gapIntents(found);
  const kept = found.keptSha === undefined ? undefined : html`; kept in the PR: <code>${found.path}</code>`;
  const open = gaps.length === 0 ? undefined : html`<br>Open questions, failing with and without the fix: ${gaps.map(oneLine).join("; ")}`;
  return { mark: tally(found).regressions > 0 ? "no" : "yes", what, detail: html`${said}${kept}${open}` };
}

function culprit(ledger: Ledger, facts: Facts, bug: Bug): Check {
  const what = "The commit that caused it is known, or it was always broken";
  const located = note<LocateResult>(ledger, facts.night, bug.id, "locate");
  if (located === undefined) {
    return { mark: "not_run", what, detail: "the Locator did not run" };
  }
  if (located.located) {
    const { sha, subject, author, date } = located.culprit;
    const detail = html`culprit ${commitLink(facts.night.target, sha)} “${oneLine(subject)}” by ${oneLine(author)}, ${date.slice(0, 10)}; still good at ${located.goodTag}`;
    return { mark: "yes", what, detail };
  }
  // The Locator's words when the test failed with the symptom at the oldest release it tried.
  const oldest = /^not a regression: fails at (.+)$/.exec(located.reason)?.[1];
  return oldest === undefined
    ? { mark: "no", what, detail: `no commit named: ${oneLine(located.reason)}` }
    : { mark: "yes", what, detail: `always broken, as far back as we looked: it fails at ${oldest} too` };
}

/** The other banked tests run against this fix (D55). */
function alsoFixes(ledger: Ledger, facts: Facts, bug: Bug): Check {
  const what = "Checked against the other banked bugs";
  const hits = note<CrossFixHit[]>(ledger, facts.night, bug.id, "also_fixes");
  const { night } = facts;
  const others = listBankResults(ledger, night.id, night.baseSha).filter((r) => r.bugId !== bug.id);
  if (hits !== undefined && hits.length > 0) {
    return { mark: "yes", what, detail: `also fixes ${hits.map((hit) => `upstream issue ${hit.issue}`).join(", ")}` };
  }
  return hits === undefined || others.length === 0
    ? { mark: "not_run", what, detail: "no other banked test was run for it" }
    : { mark: "yes", what, detail: "it also fixes none of those checked, and breaks none" };
}

/** The bug's events since its last push: an earlier round's result says nothing about the PR's head. */
function sinceLastPush(facts: Facts, bug: Bug): BugEvent[] {
  const own = facts.events.filter((e) => e.bugId === bug.id);
  const push = own.findLastIndex((e) => e.to === "pr_open");
  return push === -1 ? [] : own.slice(push + 1);
}

const coverageText = (result: GateResult | undefined): string => {
  if (result === undefined) {
    return "new-code coverage is not in the ledger";
  }
  return result.newCoverage === undefined ? "SonarQube gave no new-code coverage" : `new-code coverage ${result.newCoverage}%`;
};

function gateChecks(ledger: Ledger, facts: Facts, bug: Bug): Check[] {
  const [ci, sonar] = ["CI is green on the pull request", "The SonarQube quality gate passed"];
  const head = note<string>(ledger, facts.night, bug.id, "head_sha");
  const since = sinceLastPush(facts, bug);
  const failure = since.find((e) => e.to === "gate_failed")?.reason;
  const timedOut = since.find((e) => e.to === "stopped")?.reason;
  const forHead = <T extends { sha: string }>(value: T | undefined) => (value !== undefined && value.sha === head ? value : undefined);
  const waiting = "no result in the ledger";

  const ciCheck = (): Check => {
    if (forHead(note<{ sha: string }>(ledger, facts.night, bug.id, "ci_passed")) !== undefined) {
      return { mark: "yes", what: ci, detail: html`at ${commitLink(facts.night.target, head as string)}` };
    }
    const bad = [failure, timedOut].find((reason) => /^CI (failed|timed out)/.test(reason ?? ""));
    return bad === undefined ? { mark: "not_run", what: ci, detail: waiting } : { mark: "no", what: ci, detail: oneLine(bad) };
  };
  const sonarCheck = (): Check => {
    const coverage = coverageText(forHead(note<GateResult>(ledger, facts.night, bug.id, "gate_result")));
    if (since.some((e) => e.to === "gate_passed")) {
      return { mark: "yes", what: sonar, detail: coverage };
    }
    if (failure?.startsWith("SonarQube") === true) {
      return { mark: "no", what: sonar, detail: `${oneLine(failure)}; ${coverage}` };
    }
    return timedOut?.startsWith("SonarQube timed out") === true
      ? { mark: "no", what: sonar, detail: oneLine(timedOut) }
      : { mark: "not_run", what: sonar, detail: waiting };
  };
  return [ciCheck(), sonarCheck()];
}
