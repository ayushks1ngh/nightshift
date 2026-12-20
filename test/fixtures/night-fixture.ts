// A night with 3 fake bugs for the pull-the-plug test. Run as a child process with one JSON
// argument (FixtureOptions), or call runFixtureNight in-process.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isEntryPoint } from "../../src/entry.js";
import { runNight, type NightSummary } from "../../src/night-runner.js";
import { STEP_NAMES, type StepFn, type StepFns, type StepName, type StepResult } from "../../src/omega/bug-workflow.js";
import { openPullRequest } from "../../src/roles/publisher.js";
import { emptyState, fakeApi, type FakeState } from "../fakes/api.js";

export const FIXTURE_TARGET = "octocat/hello-world";
export const FIXTURE_BUGS = ["bug-1", "bug-2", "bug-3"].map((id) => ({ id, title: `Fixture ${id}` }));

export interface FixtureOptions {
  dir: string;
  baseSha?: string;
  /** Append the call line, then never return. */
  hang?: { bug: string; step: StepName };
  /** SIGKILL this process as soon as this bug's publish effect succeeds. */
  killAfterEffect?: string;
  /** Never return from this bug's "create PR" call to the fake GitHub, before or after the PR is made. */
  hangInOpenPr?: { bug: string; when: "before" | "after" };
  /** The open-PR claim lease; short, so a rerun's wait for a dead attempt's claim stays short. */
  claimLeaseMs?: number;
}

export const FIXTURE_LEASE_MS = 3000;

/** One JSON line per step call (`{ bug, step }`) and per effect run (`{ bug, effect }`). */
export interface EffectLine {
  bug: string;
  step?: StepName;
  effect?: string;
}

export const paths = (dir: string) => ({
  effects: join(dir, "effects.jsonl"),
  ledger: join(dir, "night.sqlite"),
  journal: join(dir, "journal.sqlite"),
  runs: join(dir, "runs"),
  api: join(dir, "github.json"),
});

/** The fake GitHub's state, kept in a file so it outlives a killed process. */
export function loadApi(dir: string): FakeState {
  const file = paths(dir).api;
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as FakeState) : emptyState("octocat");
}

function fixtureSteps(options: FixtureOptions): StepFns {
  const file = paths(options.dir).effects;
  const append = (line: EffectLine) => appendFileSync(file, `${JSON.stringify(line)}\n`);
  const bugOf = (head: string) => head.split("/").at(-1) as string;
  const hang = (head: string, when: "before" | "after") =>
    options.hangInOpenPr?.bug === bugOf(head) && options.hangInOpenPr.when === when
      ? new Promise<void>(() => setInterval(() => undefined, 60_000))
      : undefined;
  const api = fakeApi({
    load: () => loadApi(options.dir),
    save: (state) => writeFileSync(paths(options.dir).api, JSON.stringify(state)),
    beforeCreate: (head) => hang(head, "before"),
    afterCreate: (head) => {
      append({ bug: bugOf(head), effect: "open-pr" });
      return hang(head, "after");
    },
  });
  const step =
    (name: StepName): StepFn =>
    async ({ nightId, bug, journal }): Promise<StepResult> => {
      append({ bug: bug.id, step: name });
      if (options.hang?.bug === bug.id && options.hang.step === name) {
        await new Promise(() => setInterval(() => undefined, 60_000));
      }
      if (name !== "publish") {
        return { data: {} };
      }
      const pr = await openPullRequest({
        journal,
        taskId: `${nightId}/${bug.id}`,
        github: { repo: "octocat/hello-world", token: "fixture-token", fetch: api.fetch },
        branch: `hindsight/${nightId}/${bug.id}`,
        base: "main",
        title: `Hindsight: ${bug.title}`,
        body: "fixture",
        claimLeaseMs: options.claimLeaseMs ?? FIXTURE_LEASE_MS,
      });
      if (options.killAfterEffect === bug.id) {
        process.kill(process.pid, "SIGKILL");
      }
      return { data: { pr: pr.number } };
    };
  return Object.fromEntries(STEP_NAMES.map((name) => [name, step(name)])) as Record<StepName, StepFn>;
}

export function runFixtureNight(options: FixtureOptions): Promise<NightSummary> {
  const p = paths(options.dir);
  return runNight({
    target: FIXTURE_TARGET,
    baseSha: options.baseSha ?? "base-1",
    bugs: FIXTURE_BUGS,
    steps: fixtureSteps(options),
    ledgerPath: p.ledger,
    journalPath: p.journal,
    log: { runsDir: p.runs, write: () => undefined },
  });
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  await runFixtureNight(JSON.parse(process.argv[2] ?? "{}") as FixtureOptions);
}
