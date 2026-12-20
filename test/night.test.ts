import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { demoBugs } from "../src/demo.js";
import { closeLedger, enqueueBugs, moveBug, openLedger, recordTirionRun, startOrResumeNight } from "../src/ledger/index.js";
import {
  EXIT_BAD_ARGS,
  EXIT_FAILED,
  EXIT_OK,
  isEntryPoint,
  loadDotEnv,
  logOutcomes,
  main,
  requireTokens,
  type RealNight,
} from "../src/night.js";
import { tempDir } from "./helpers.js";

const fixed = () => new Date("2026-12-20T01:02:03.004Z");

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const deps = { now: fixed, out: (t: string) => out.push(t), err: (t: string) => err.push(t) };
  return { out, err, deps };
}

afterEach(() => {
  vi.restoreAllMocks();
});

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
        "usage: npm run night -- --target <owner>/<repo> [--limit <n>] [--until <HH:MM> | --hours <n>] [--backtest] [--demo <n>]\n",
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
    expect(await main(["--target", "ayushks1ngh/black"], { realNight: async () => undefined })).toBe(EXIT_OK);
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
    } finally {
      temp.remove();
    }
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
