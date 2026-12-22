import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LOCK_FILE } from "../src/lock.js";
import { countDemoPrs, countStepDone, demoBugs } from "../src/demo.js";
import { openJournal } from "../src/omega/effects.js";
import { parseArgs, type NightArgs } from "../src/args.js";
import {
  closeLedger,
  enqueueBugs,
  finishNight,
  moveBug,
  openLedger,
  recordTirionRun,
  setPrNumber,
  startOrResumeNight,
} from "../src/ledger/index.js";
import {
  EXIT_BAD_ARGS,
  EXIT_FAILED,
  EXIT_LOCKED,
  EXIT_OK,
  isEntryPoint,
  journalPathFor,
  memoryDirFor,
  loadDotEnv,
  logOutcomes,
  main,
  nightTagFor,
  pickBugs,
  requireTokens,
  whyNotFresh,
  type RealNight,
} from "../src/night.js";
import type { OpenBug } from "../src/roles/dispatcher.js";
import { getTarget } from "../src/target/config.js";
import { emptyState, memoryApi } from "./fakes/api.js";
import { instantRetry, tempDir } from "./helpers.js";

const fixed = () => new Date("2026-12-20T01:02:03.004Z");

// The night lock of a live night sits beside its ledger: keep it out of the repository's .omega.
const lockHome = tempDir("night-lock-");
const liveLedger = join(lockHome.dir, "night.sqlite");

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const deps = { now: fixed, out: (t: string) => out.push(t), err: (t: string) => err.push(t), ledgerPath: liveLedger };
  return { out, err, deps };
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  lockHome.remove();
});

/** A live process whose command line names `src/night.ts`, as a running night's does; resolves once it runs. */
async function fakeNightProcess() {
  const proc = spawn(process.execPath, ["-e", "process.stdout.write('up'); setInterval(() => {}, 1000)", "src/night.ts"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  await new Promise((resolve) => proc.stdout.once("data", resolve));
  return { pid: proc.pid as number, stop: () => proc.kill("SIGKILL") };
}

/** A pid no process has: a child that has already exited. */
async function deadPid(): Promise<number> {
  const proc = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((resolve) => proc.on("exit", resolve));
  return proc.pid as number;
}

const writeLock = (dir: string, pid: number) =>
  writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid, startedAt: "2026-12-20T00:00:00.000Z", command: "node src/night.ts", host: "h" }));

describe("main", () => {
  it("runs a real night for a known target with its config and limit", async () => {
    const { out, err, deps } = capture();
    const seen: unknown[] = [];
    const realNight: RealNight = async (args, config) => {
      seen.push([args.limit, config.upstream]);
    };
    expect(await main(["--target", "ayushks1ngh/black", "--limit", "5"], { ...deps, realNight })).toBe(EXIT_OK);
    expect(seen).toEqual([[5, "psf/black"]]);
    expect(out).toEqual([
      "2026-12-20T01:02:03.004Z [night] night starting for ayushks1ngh/black: bugs from psf/black, up to 5\n",
    ]);
    expect(err).toEqual([]);
  });

  it("returns 2 for a target without a config", async () => {
    const { out, err, deps } = capture();
    expect(await main(["--target", "octocat/hello-world"], deps)).toBe(EXIT_BAD_ARGS);
    expect(out).toEqual([]);
    expect(err[0]).toContain('error: unknown target "octocat/hello-world"; known targets: ayushks1ngh/black');
  });

  it("refuses a live night on a backtest-only target with exit 2, and runs its backtest and the demo", async () => {
    const { out, err, deps } = capture();
    const ran: string[] = [];
    const realNight: RealNight = async () => {
      ran.push("night");
    };
    const realBacktest: RealNight = async (args, config) => {
      ran.push(`backtest ${config.key} mineOnly=${args.mineOnly === true} fresh=${args.fresh === true} ledger=${args.ledger}`);
    };
    for (const extra of [[], ["--hours", "6"], ["--fresh", "--ledger", join(lockHome.dir, "scratch.sqlite")]]) {
      expect(await main(["--target", "ayushks1ngh/packaging", ...extra], { ...deps, realNight, realBacktest })).toBe(EXIT_BAD_ARGS);
    }
    expect(ran).toEqual([]);
    expect(out).toEqual([]);
    expect(err).toEqual(
      Array(3).fill(
        "2026-12-20T01:02:03.004Z [night] error: ayushks1ngh/packaging is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)\n",
      ),
    );
    // Refused before the lock: none was left behind.
    expect(existsSync(join(lockHome.dir, LOCK_FILE))).toBe(false);

    const scratch = join(lockHome.dir, "scratch.sqlite");
    const argv = ["--target", "ayushks1ngh/packaging", "--backtest", "--mine-only", "--fresh", "--ledger", scratch];
    expect(await main(argv, { ...deps, realNight, realBacktest })).toBe(EXIT_OK);
    expect(ran).toEqual([`backtest ayushks1ngh/packaging mineOnly=true fresh=true ledger=${scratch}`]);
    expect(out).toEqual([
      "2026-12-20T01:02:03.004Z [night] mine-only backtest starting for ayushks1ngh/packaging: past bugs from pypa/packaging, up to 10\n",
    ]);

    const demoDir = join(lockHome.dir, "demo");
    expect(await main(["--target", "ayushks1ngh/packaging", "--demo", "1"], { ...deps, demoDir, demoStepMs: 1 })).toBe(EXIT_OK);
  });

  it("returns 1 when the night fails", async () => {
    const { err, deps } = capture();
    const realNight: RealNight = async () => {
      throw new Error("clone failed");
    };
    expect(await main(["--target", "ayushks1ngh/black"], { ...deps, realNight })).toBe(EXIT_FAILED);
    expect(err).toEqual(["2026-12-20T01:02:03.004Z [night] error: the night failed: clone failed\n"]);
  });

  it("prints the error and usage and returns 2 without a target", async () => {
    const { out, err, deps } = capture();
    expect(await main([], deps)).toBe(EXIT_BAD_ARGS);
    expect(out).toEqual([]);
    expect(err).toEqual([
      "2026-12-20T01:02:03.004Z [night] error: missing --target owner/repo\n" +
        "usage: npm run night -- --target <owner>/<repo> [--limit <n>] [--until <HH:MM> | --hours <n>] [--fresh] [--no-skeptic] [--ledger <path>] [--backtest [--mine-only]] [--demo <n> [--demo-dir <path>] [--demo-step-ms <n>]]\n",
    ]);
  });

  it("returns 2 for a malformed target", async () => {
    const { err, deps } = capture();
    expect(await main(["--target", "nope"], deps)).toBe(EXIT_BAD_ARGS);
    expect(err[0]).toContain('target "nope" must look like owner/repo');
  });

  it("writes to stdout and stderr by default", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await main(["--target", "ayushks1ngh/black"], { realNight: async () => undefined, ledgerPath: liveLedger })).toBe(EXIT_OK);
    expect(await main([])).toBe(EXIT_BAD_ARGS);
    expect(stdout).toHaveBeenCalledTimes(1);
    expect(stderr).toHaveBeenCalledTimes(1);
  });

  it("runs fake demo bugs, and a second run resumes the same night", async () => {
    const temp = tempDir("demo-");
    try {
      const { out, deps } = capture();
      const demo = { ...deps, demoDir: temp.dir, demoStepMs: 0 };
      const argv = ["--target", "octocat/hello-world", "--demo", "2"];
      expect(await main(argv, demo)).toBe(EXIT_OK);
      expect(out).toContain("2026-12-20T01:02:03.004Z [demo-2] publish done, now pr_open\n");
      expect(out.join("")).toContain("opened a fake PR");
      out.length = 0;
      expect(await main(argv, demo)).toBe(EXIT_OK);
      expect(out[0]).toContain("resuming night 2026-12-20-octocat-hello-world for octocat/hello-world at base demo");
      expect(out.join("")).not.toContain("started");
      const log = readFileSync(join(temp.dir, "runs", "2026-12-20-octocat-hello-world", "night-shift.log"), "utf8");
      expect(log).toContain("[demo-1] triage started");
      const journal = await openJournal(join(temp.dir, "journal.sqlite"));
      try {
        expect(await countStepDone(journal, "2026-12-20-octocat-hello-world", "demo-2", "fix")).toBe(1);
        expect(await countDemoPrs(journal, "2026-12-20-octocat-hello-world", "demo-2")).toBe(1);
      } finally {
        journal.close();
      }
      expect(existsSync(join(temp.dir, LOCK_FILE))).toBe(false);
    } finally {
      temp.remove();
    }
  });

  it("takes the demo's state folder and step time from --demo-dir and --demo-step-ms", async () => {
    const temp = tempDir("demo-dir-");
    try {
      const { deps } = capture();
      const dir = join(temp.dir, "plug");
      expect(await main(["--target", "octocat/hello-world", "--demo", "1", "--demo-dir", dir, "--demo-step-ms", "1"], deps)).toBe(EXIT_OK);
      expect(existsSync(join(dir, "night.sqlite"))).toBe(true);
    } finally {
      temp.remove();
    }
  });
});

describe("the night lock", () => {
  it("refuses a second night with exit 3 while a running night holds the lock, before any ledger write", async () => {
    const temp = tempDir("lock-held-");
    const holder = await fakeNightProcess();
    try {
      writeLock(temp.dir, holder.pid);
      const { out, err, deps } = capture();
      expect(await main(["--target", "octocat/hello-world", "--demo", "2"], { ...deps, demoDir: temp.dir, demoStepMs: 0 })).toBe(EXIT_LOCKED);
      expect(err).toEqual([
        `2026-12-20T01:02:03.004Z [night] another night is already running on this ledger (pid ${holder.pid}, since 2026-12-20T00:00:00.000Z); not starting a second one\n`,
      ]);
      expect(out).toEqual([]);
      expect(existsSync(join(temp.dir, "night.sqlite"))).toBe(false);
      expect(JSON.parse(readFileSync(join(temp.dir, LOCK_FILE), "utf8"))).toMatchObject({ pid: holder.pid });

      // A live night and a backtest on the same ledger share the lock.
      const ledgerPath = join(temp.dir, "night.sqlite");
      const realNight: RealNight = async () => undefined;
      expect(await main(["--target", "ayushks1ngh/black", "--ledger", ledgerPath], { ...deps, realNight })).toBe(EXIT_LOCKED);
      expect(await main(["--target", "ayushks1ngh/black", "--backtest"], { ...deps, realBacktest: realNight, ledgerPath })).toBe(EXIT_LOCKED);
      expect(existsSync(ledgerPath)).toBe(false);
    } finally {
      holder.stop();
      temp.remove();
    }
  });

  it("takes over a stale lock whose pid is not running, and releases it at the end", async () => {
    const temp = tempDir("lock-stale-");
    try {
      const pid = await deadPid();
      writeLock(temp.dir, pid);
      const { out, deps } = capture();
      expect(await main(["--target", "octocat/hello-world", "--demo", "1"], { ...deps, demoDir: temp.dir, demoStepMs: 0 })).toBe(EXIT_OK);
      expect(out[0]).toBe(`2026-12-20T01:02:03.004Z [night] took over a stale lock from pid ${pid} (not running)\n`);
      expect(existsSync(join(temp.dir, LOCK_FILE))).toBe(false);
    } finally {
      temp.remove();
    }
  });

  it("releases the lock when the night fails", async () => {
    const { deps } = capture();
    const realNight: RealNight = async () => {
      expect(existsSync(join(lockHome.dir, LOCK_FILE))).toBe(true);
      throw new Error("clone failed");
    };
    expect(await main(["--target", "ayushks1ngh/black"], { ...deps, realNight })).toBe(EXIT_FAILED);
    expect(existsSync(join(lockHome.dir, LOCK_FILE))).toBe(false);
  });
});

/** A ledger whose finished night left black-1 with fork PR 1 waiting, and black-2 triaged as not a bug. */
function ledgerWithPrs(path: string): void {
  const ledger = openLedger(path, { now: fixed });
  const { night } = startOrResumeNight(ledger, "ayushks1ngh/black", "abc");
  enqueueBugs(ledger, night.id, [
    { id: "black-1", title: "a" },
    { id: "black-2", title: "b" },
  ]);
  for (const state of ["triaged", "reproduced", "verified", "fixed", "pr_open", "gate_passed", "ready_for_review"] as const) {
    moveBug(ledger, night.id, "black-1", state);
  }
  setPrNumber(ledger, night.id, "black-1", 1);
  moveBug(ledger, night.id, "black-2", "stopped", "triage: not_bug: a question");
  finishNight(ledger, night.id);
  closeLedger(ledger);
}

const argsOf = (argv: string[]): NightArgs => {
  const parsed = parseArgs(["--target", "ayushks1ngh/black", ...argv]);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.args;
};

describe("--fresh and --ledger", () => {
  it("refuses --fresh on the default ledger once earlier nights opened PRs, unless a scratch ledger is given", async () => {
    const temp = tempDir("fresh-");
    try {
      const ledgerPath = join(temp.dir, "night.sqlite");
      expect(whyNotFresh(argsOf(["--fresh"]), "ayushks1ngh/black", ledgerPath)).toBeUndefined();
      ledgerWithPrs(ledgerPath);
      expect(whyNotFresh(argsOf([]), "ayushks1ngh/black", ledgerPath)).toBeUndefined();
      expect(whyNotFresh(argsOf(["--fresh"]), "someone/else", ledgerPath)).toBeUndefined();
      expect(whyNotFresh(argsOf(["--fresh", "--ledger", join(temp.dir, "scratch.sqlite")]), "ayushks1ngh/black", ledgerPath)).toBeUndefined();
      const refusal = `--fresh ignores earlier nights, and earlier nights in ${ledgerPath} opened 1 PR(s) for ayushks1ngh/black; give it a scratch ledger with --ledger <path>`;
      expect(whyNotFresh(argsOf(["--fresh"]), "ayushks1ngh/black", ledgerPath)).toBe(refusal);
      // Naming the default ledger itself is no scratch ledger.
      expect(whyNotFresh(argsOf(["--fresh", "--ledger", join(temp.dir, ".", "night.sqlite")]), "ayushks1ngh/black", ledgerPath)).toBe(refusal);

      const { out, err, deps } = capture();
      const seen: NightArgs[] = [];
      const realNight: RealNight = async (args) => {
        seen.push(args);
      };
      const run = (argv: string[]) => main(["--target", "ayushks1ngh/black", ...argv], { ...deps, realNight, ledgerPath });
      expect(await run(["--fresh"])).toBe(EXIT_BAD_ARGS);
      expect(err[0]).toContain(`error: ${refusal}`);
      expect(out).toEqual([]);
      expect(seen).toEqual([]);
      const scratch = join(temp.dir, "scratch.sqlite");
      expect(await run(["--fresh", "--ledger", scratch])).toBe(EXIT_OK);
      expect(seen).toEqual([expect.objectContaining({ fresh: true, ledger: scratch })]);
    } finally {
      temp.remove();
    }
  });

  it("gives a scratch ledger its own journal, lessons and night ids", () => {
    expect(memoryDirFor(undefined)).toBe(".omega/memory");
    expect(memoryDirFor("./.omega/night.sqlite")).toBe(".omega/memory");
    expect(memoryDirFor("/tmp/demo/Night 2.sqlite")).toBe("/tmp/demo/Night 2.memory");
    expect(journalPathFor(undefined)).toBe(".omega/journal.sqlite");
    expect(journalPathFor(".omega/night.sqlite")).toBe(".omega/journal.sqlite");
    expect(journalPathFor("/tmp/demo/Night 2.sqlite")).toBe("/tmp/demo/Night 2.journal.sqlite");
    expect(nightTagFor(undefined)).toBeUndefined();
    expect(nightTagFor("./.omega/night.sqlite")).toBeUndefined();
    expect(nightTagFor("/tmp/demo/Night 2.sqlite")).toBe("scratch-night-2");
    expect(nightTagFor("/tmp/__.sqlite")).toBe("scratch");
  });
});

describe("pickBugs", () => {
  const config = getTarget("ayushks1ngh/black");
  const open = (n: number, updatedAt?: string): OpenBug => ({
    id: `black-${n}`,
    title: `bug ${n}`,
    createdAt: "2026-12-01T00:00:00Z",
    ...(updatedAt === undefined ? {} : { updatedAt }),
  });

  async function pick(argv: string[], bugs: OpenBug[]) {
    const temp = tempDir("pick-");
    try {
      const ledgerPath = join(temp.dir, "night.sqlite");
      ledgerWithPrs(ledgerPath);
      const api = memoryApi(emptyState());
      api.state.pulls.push({ number: 1, head: "h", base: "main", title: "t", body: "b", sha: "s", state: "open" });
      const said: string[] = [];
      const picked = await pickBugs(argsOf(argv), config, {
        ledgerPath,
        github: { repo: config.fork, token: "gh", fetch: api.fetch, retry: instantRetry() },
        token: "gh",
        now: () => new Date("2026-12-21T01:00:00.000Z"),
        say: (line) => said.push(line),
        fetchBugs: async () => bugs,
      });
      return { ...picked, said, calls: api.calls };
    } finally {
      temp.remove();
    }
  }

  it("leaves out what earlier nights settled before taking --limit bugs", async () => {
    const picked = await pick(["--limit", "2"], [open(1), open(3), open(2), open(4), open(5)]);
    expect(picked.bugs.map((b) => b.id)).toEqual(["black-3", "black-4"]);
    expect(picked.history.map((d) => [d.bugId, d.queue])).toEqual([
      ["black-1", false],
      ["black-2", false],
    ]);
    expect(picked.history[0]?.reason).toMatch(/^fork PR #1 waiting for a person at ready_for_review from night /);
    expect(picked.calls).toEqual(["GET /repos/ayushks1ngh/black/pulls/1"]);
    expect(picked.said).toEqual(["read 5 open bug(s) from psf/black", "left out 2 bug(s) that earlier nights already worked on"]);
  });

  it("queues a not_bug again when the issue changed, but only when it fits the limit", async () => {
    const changed = [open(2, "2026-12-20T09:00:00Z"), open(3)];
    const fits = await pick(["--limit", "2"], changed);
    expect(fits.bugs.map((b) => b.id)).toEqual(["black-2", "black-3"]);
    expect(fits.history.map((d) => [d.bugId, d.queue])).toEqual([["black-2", true]]);
    expect(fits.said).toEqual(["read 2 open bug(s) from psf/black"]);
    const cut = await pick(["--limit", "1"], [open(3), ...changed.slice(0, 1)]);
    expect(cut.bugs.map((b) => b.id)).toEqual(["black-3"]);
    expect(cut.history).toEqual([]);
  });

  it("queues everything with --fresh", async () => {
    const picked = await pick(["--fresh", "--limit", "2"], [open(1), open(2), open(3)]);
    expect(picked.bugs.map((b) => b.id)).toEqual(["black-1", "black-2"]);
    expect(picked.history).toEqual([]);
    expect(picked.calls).toEqual([]);
    expect(picked.said).toEqual(["read 3 open bug(s) from psf/black", "--fresh: ignoring earlier nights; any open bug may be queued"]);
  });
});

describe("tokens and .env", () => {
  it("names the missing tokens and never their values", () => {
    expect(() => requireTokens({})).toThrow("GITHUB_TOKEN and SONAR_TOKEN must be set, in the environment or in .env");
    expect(() => requireTokens({ GITHUB_TOKEN: "gh-secret", SONAR_TOKEN: " " })).toThrow(/^SONAR_TOKEN must be set/);
    expect(requireTokens({ GITHUB_TOKEN: " gh ", SONAR_TOKEN: "sq" })).toEqual({ github: "gh", sonar: "sq" });
  });

  it("loads .env with Node's parser when it exists", () => {
    const temp = tempDir("dotenv-");
    try {
      expect(loadDotEnv(join(temp.dir, ".env"))).toBe(false);
      writeFileSync(join(temp.dir, ".env"), "HINDSIGHT_TEST_VALUE=from-dotenv\n");
      expect(loadDotEnv(join(temp.dir, ".env"))).toBe(true);
      expect(process.env.HINDSIGHT_TEST_VALUE).toBe("from-dotenv");
    } finally {
      delete process.env.HINDSIGHT_TEST_VALUE;
      temp.remove();
    }
  });
});

describe("logOutcomes", () => {
  it("logs each bug's state, stop reason and Tirion cost", () => {
    const temp = tempDir("outcomes-");
    try {
      const ledgerPath = join(temp.dir, "night.sqlite");
      const ledger = openLedger(ledgerPath, { now: fixed });
      const { night } = startOrResumeNight(ledger, "ayushks1ngh/black", "abc");
      enqueueBugs(ledger, night.id, [
        { id: "black-1", title: "a" },
        { id: "black-2", title: "b" },
      ]);
      moveBug(ledger, night.id, "black-1", "stopped", "triage: not_bug: style");
      const run = { bugId: "black-1", step: "triage", sessionId: "s", exitCode: 0, exitClassification: "success", permissionDecisions: 0 };
      recordTirionRun(ledger, night.id, { ...run, costUsdMicros: 1_250_000 });
      recordTirionRun(ledger, night.id, { ...run, costUsdMicros: 250_000 });
      closeLedger(ledger);
      const { out } = capture();
      logOutcomes(night.id, { runsDir: join(temp.dir, "runs"), now: fixed, write: (t) => out.push(t) }, ledgerPath);
      expect(out).toEqual([
        "2026-12-20T01:02:03.004Z [black-1] outcome stopped: triage: not_bug: style; tirion cost est. $1.5000\n",
        "2026-12-20T01:02:03.004Z [black-2] outcome queued; tirion cost est. $0.0000\n",
      ]);
    } finally {
      temp.remove();
    }
  });
});

describe("demoBugs", () => {
  it("numbers the bugs from 1", () => {
    expect(demoBugs(2)).toEqual([
      { id: "demo-1", title: "Demo bug 1" },
      { id: "demo-2", title: "Demo bug 2" },
    ]);
  });
});

describe("isEntryPoint", () => {
  const thisFile = fileURLToPath(import.meta.url);

  it("is true when the entry is the module's own file", () => {
    expect(isEntryPoint(thisFile, pathToFileURL(thisFile).href)).toBe(true);
  });

  it("is false for another file", () => {
    expect(isEntryPoint(thisFile, new URL("../src/night.ts", import.meta.url).href)).toBe(false);
  });

  it("is false without an entry", () => {
    expect(isEntryPoint(undefined, import.meta.url)).toBe(false);
  });

  it("is false when the entry does not exist", () => {
    expect(isEntryPoint("/no/such/file.ts", import.meta.url)).toBe(false);
  });
});
