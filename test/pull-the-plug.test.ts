// Kill a night with SIGKILL at awkward moments, run it again, and check nothing finished runs twice.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, currentNight, getBug, loadCheckpoint, openLedger } from "../src/ledger/index.js";
import type { BugState } from "../src/bug/states.js";
import { nightLogPath } from "../src/run-log.js";
import {
  FIXTURE_TARGET,
  paths,
  runFixtureNight,
  type EffectLine,
  type FixtureOptions,
} from "./fixtures/night-fixture.js";
import { tempDir } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/night-fixture.ts", import.meta.url));
const WAIT_MS = 15_000;
const TEST_MS = 40_000;

let temp: ReturnType<typeof tempDir>;
let child: ChildProcess | undefined;

beforeEach(() => {
  temp = tempDir("plug-");
});

afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  temp.remove();
});

interface Started {
  child: ChildProcess;
  exited: Promise<NodeJS.Signals | null>;
  stderr: () => string;
}

function startChild(options: FixtureOptions): Started {
  const proc = spawn(process.execPath, ["--import", "tsx", FIXTURE, JSON.stringify(options)], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "pipe"],
  });
  child = proc;
  let stderr = "";
  proc.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const exited = new Promise<NodeJS.Signals | null>((resolve) => proc.on("exit", (_code, signal) => resolve(signal)));
  return { child: proc, exited, stderr: () => stderr };
}

async function waitFor(what: string, check: () => boolean, started: Started): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!check()) {
    if (started.child.exitCode !== null) {
      throw new Error(`the fixture exited (${started.child.exitCode}) before ${what}:\n${started.stderr()}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${WAIT_MS} ms waiting for ${what}:\n${started.stderr()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function withTimeout<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${WAIT_MS} ms waiting for ${what}`)), WAIT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function effectLines(): EffectLine[] {
  const file = paths(temp.dir).effects;
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as EffectLine);
}

const count = (bug: string, key: "step" | "effect", value: string) =>
  effectLines().filter((line) => line.bug === bug && line[key] === value).length;

function stateOf(bugId: string): BugState | undefined {
  if (!existsSync(paths(temp.dir).ledger)) {
    return undefined;
  }
  const ledger = openLedger(paths(temp.dir).ledger);
  try {
    const night = currentNight(ledger, FIXTURE_TARGET);
    return night === undefined ? undefined : getBug(ledger, night.id, bugId)?.state;
  } finally {
    closeLedger(ledger);
  }
}

/** Whether the ledger holds a workflow checkpoint for `bugId` showing `step` completed. */
function checkpointed(bugId: string, step: string): boolean {
  if (!existsSync(paths(temp.dir).ledger)) {
    return false;
  }
  const ledger = openLedger(paths(temp.dir).ledger);
  try {
    const night = currentNight(ledger, FIXTURE_TARGET);
    const checkpoint = night === undefined ? undefined : loadCheckpoint(ledger, night.id, bugId);
    const done = (checkpoint as { completedNodeIds?: unknown } | undefined)?.completedNodeIds;
    return Array.isArray(done) && done.includes(step);
  } finally {
    closeLedger(ledger);
  }
}

async function killChild(started: Started): Promise<void> {
  started.child.kill("SIGKILL");
  expect(await withTimeout(started.exited, "the fixture to die")).toBe("SIGKILL");
}

const ALL_PR_OPEN = { "bug-1": "pr_open", "bug-2": "pr_open", "bug-3": "pr_open" };

describe("pull the plug", () => {
  it(
    "resumes a bug killed mid-step and re-runs only that step",
    async () => {
      const started = startChild({ dir: temp.dir, hang: { bug: "bug-2", step: "fix" } });
      await waitFor(
        "bug-2 to hang in fix at located",
        () => stateOf("bug-2") === "located" && count("bug-2", "step", "fix") === 1,
        started,
      );
      await killChild(started);

      const summary = await runFixtureNight({ dir: temp.dir });

      expect(summary.resumed).toBe(true);
      expect(summary.states).toEqual(ALL_PR_OPEN);
      for (const step of ["triage", "reproduce", "verify", "locate", "fix", "publish"]) {
        expect(count("bug-1", "step", step), `bug-1 ${step}`).toBe(1);
        expect(count("bug-3", "step", step), `bug-3 ${step}`).toBe(1);
      }
      for (const step of ["triage", "reproduce", "verify", "locate", "publish"]) {
        expect(count("bug-2", "step", step), `bug-2 ${step}`).toBe(1);
      }
      expect(count("bug-2", "step", "fix")).toBe(2);
      for (const bug of ["bug-1", "bug-2", "bug-3"]) {
        expect(count(bug, "effect", "open-pr"), `${bug} open-pr`).toBe(1);
      }
      const log = readFileSync(nightLogPath(summary.nightId, paths(temp.dir).runs), "utf8");
      expect(log).toContain("[bug-2] resuming after triage, reproduce, verify, locate");
    },
    TEST_MS,
  );

  it(
    "never repeats an effect when killed right after it, before the checkpoint",
    async () => {
      const started = startChild({ dir: temp.dir, killAfterEffect: "bug-1" });
      expect(await withTimeout(started.exited, "the fixture to kill itself")).toBe("SIGKILL");
      expect(count("bug-1", "effect", "open-pr")).toBe(1);
      expect(stateOf("bug-1")).toBe("fixed");

      const summary = await runFixtureNight({ dir: temp.dir });

      expect(summary.states).toEqual(ALL_PR_OPEN);
      expect(count("bug-1", "step", "publish")).toBe(2);
      expect(count("bug-1", "effect", "open-pr")).toBe(1);
    },
    TEST_MS,
  );

  it(
    "keeps the first night's base commit when resumed with another",
    async () => {
      const started = startChild({ dir: temp.dir, baseSha: "first-sha", hang: { bug: "bug-1", step: "reproduce" } });
      // Reaching `triaged` comes before the checkpoint after triage is saved; a kill in between
      // rightly re-runs triage, so wait for the checkpoint itself.
      await waitFor(
        "bug-1 to reach triaged with its triage checkpoint saved",
        () => stateOf("bug-1") === "triaged" && checkpointed("bug-1", "triage"),
        started,
      );
      await killChild(started);

      const summary = await runFixtureNight({ dir: temp.dir, baseSha: "second-sha" });

      expect(summary).toMatchObject({ resumed: true, baseSha: "first-sha", states: ALL_PR_OPEN });
      expect(count("bug-1", "step", "triage")).toBe(1);
    },
    TEST_MS,
  );
});
