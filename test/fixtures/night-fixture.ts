// A night with 3 fake bugs for the pull-the-plug test. Run as a child process with one JSON
// argument (FixtureOptions), or call runFixtureNight in-process.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { isEntryPoint } from "../../src/night.js";
import { runNight, type NightSummary } from "../../src/night-runner.js";
import { STEP_NAMES, type StepFn, type StepFns, type StepName, type StepResult } from "../../src/omega/bug-workflow.js";
import { runEffectOnce } from "../../src/omega/effects.js";

export const FIXTURE_TARGET = "octocat/hello-world";
export const FIXTURE_BUGS = ["bug-1", "bug-2", "bug-3"].map((id) => ({ id, title: `Fixture ${id}` }));

export interface FixtureOptions {
  dir: string;
  baseSha?: string;
  /** Append the call line, then never return. */
  hang?: { bug: string; step: StepName };
  /** SIGKILL this process as soon as this bug's publish effect succeeds. */
  killAfterEffect?: string;
}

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
});

function fixtureSteps(options: FixtureOptions): StepFns {
  const file = paths(options.dir).effects;
  const append = (line: EffectLine) => appendFileSync(file, `${JSON.stringify(line)}\n`);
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
      const { result } = await runEffectOnce(journal, {
        taskId: `${nightId}/${bug.id}`,
        stepId: "open-pr",
        handler: () => {
          append({ bug: bug.id, effect: "open-pr" });
          return { pr: bug.id };
        },
      });
      if (options.killAfterEffect === bug.id) {
        process.kill(process.pid, "SIGKILL");
      }
      return { data: { pr: result } };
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
