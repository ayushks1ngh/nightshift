import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RetryOptions } from "../src/net/retry.js";
import { STEP_NAMES, type StepFn, type StepFns, type StepName, type StepResult } from "../src/omega/bug-workflow.js";

/** Retries that never wait: each wait goes to `waits` and each retry line to `lines`. */
export function instantRetry(): RetryOptions & { waits: number[]; lines: string[] } {
  const waits: number[] = [];
  const lines: string[] = [];
  return {
    waits,
    lines,
    sleep: async (ms) => {
      waits.push(ms);
    },
    log: (line) => lines.push(line),
    random: () => 0,
  };
}

/** A fresh temp dir and a function that removes it. */
export function tempDir(prefix: string): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Runs git in `cwd` and returns its trimmed output. */
export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A git repository with `src/black/__init__.py` and `tests/test_a.py` on `main`, standing in for black. */
export function makeRepo(dir: string): string {
  mkdirSync(join(dir, "src", "black"), { recursive: true });
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "src", "black", "__init__.py"), "WHERE = 'fork'\n");
  writeFileSync(join(dir, "tests", "test_a.py"), "def test_a():\n    pass\n");
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "add", ".");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "first");
  return dir;
}

export interface RecordingSteps {
  steps: StepFns;
  /** `<bug id>:<step>` per call, in order. */
  calls: string[];
}

/**
 * Steps that record each call and succeed with `{ <step>: <bug id> }`, unless `override` returns
 * something for that step and bug.
 */
export function recordingSteps(
  override: (name: StepName, bugId: string) => StepResult | Promise<StepResult | undefined> | undefined = () => undefined,
): RecordingSteps {
  const calls: string[] = [];
  const entries = STEP_NAMES.map((name): [StepName, StepFn] => [
    name,
    async ({ bug, previous }) => {
      calls.push(`${bug.id}:${name}`);
      return (await override(name, bug.id)) ?? { data: { ...previous, [name]: bug.id } };
    },
  ]);
  return { steps: Object.fromEntries(entries) as Record<StepName, StepFn>, calls };
}
