import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { demoBugs } from "../src/demo.js";
import { EXIT_BAD_ARGS, EXIT_OK, isEntryPoint, main } from "../src/night.js";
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
  it("logs two lines and returns 0 for a good target", async () => {
    const { out, err, deps } = capture();
    expect(await main(["--target", "octocat/hello-world"], deps)).toBe(EXIT_OK);
    expect(out).toEqual([
      "2026-12-20T01:02:03.004Z [night] night starting for octocat/hello-world\n",
      "2026-12-20T01:02:03.004Z [night] nothing to do yet\n",
    ]);
    expect(err).toEqual([]);
  });

  it("prints the error and usage and returns 2 without a target", async () => {
    const { out, err, deps } = capture();
    expect(await main([], deps)).toBe(EXIT_BAD_ARGS);
    expect(out).toEqual([]);
    expect(err).toEqual([
      "2026-12-20T01:02:03.004Z [night] error: missing --target owner/repo\n" +
        "usage: npm run night -- --target <owner>/<repo> [--demo <n>]\n",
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
    expect(await main(["--target", "octocat/hello-world"])).toBe(EXIT_OK);
    expect(await main([])).toBe(EXIT_BAD_ARGS);
    expect(stdout).toHaveBeenCalledTimes(2);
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
