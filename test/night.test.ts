import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_BAD_ARGS, EXIT_OK, isEntryPoint, main } from "../src/night.js";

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
  it("logs two lines and returns 0 for a good target", () => {
    const { out, err, deps } = capture();
    expect(main(["--target", "octocat/hello-world"], deps)).toBe(EXIT_OK);
    expect(out).toEqual([
      "2026-12-20T01:02:03.004Z [night] night starting for octocat/hello-world\n",
      "2026-12-20T01:02:03.004Z [night] nothing to do yet\n",
    ]);
    expect(err).toEqual([]);
  });

  it("prints the error and usage and returns 2 without a target", () => {
    const { out, err, deps } = capture();
    expect(main([], deps)).toBe(EXIT_BAD_ARGS);
    expect(out).toEqual([]);
    expect(err).toEqual([
      "2026-12-20T01:02:03.004Z [night] error: missing --target owner/repo\n" +
        "usage: npm run night -- --target <owner>/<repo>\n",
    ]);
  });

  it("returns 2 for a malformed target", () => {
    const { err, deps } = capture();
    expect(main(["--target", "nope"], deps)).toBe(EXIT_BAD_ARGS);
    expect(err[0]).toContain('target "nope" must look like owner/repo');
  });

  it("writes to stdout and stderr by default", () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(main(["--target", "octocat/hello-world"])).toBe(EXIT_OK);
    expect(main([])).toBe(EXIT_BAD_ARGS);
    expect(stdout).toHaveBeenCalledTimes(2);
    expect(stderr).toHaveBeenCalledTimes(1);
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
