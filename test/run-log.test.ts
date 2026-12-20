import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nightLogPath, openRunLog } from "../src/run-log.js";
import { tempDir } from "./helpers.js";

const fixed = () => new Date("2026-12-20T01:02:03.004Z");

let temp: ReturnType<typeof tempDir>;

beforeEach(() => {
  temp = tempDir("runlog-");
});

afterEach(() => {
  vi.restoreAllMocks();
  temp.remove();
});

describe("nightLogPath", () => {
  it("puts the log under runs/<night id> by default", () => {
    expect(nightLogPath("2026-12-20-o-r")).toBe(join("runs", "2026-12-20-o-r", "night-shift.log"));
  });
});

describe("openRunLog", () => {
  it("writes each line to the writer and appends it to the file", () => {
    const out: string[] = [];
    const log = openRunLog("n1", { runsDir: temp.dir, now: fixed, write: (t) => out.push(t) });
    log("starting");
    log("triaged", "bug-7");
    const expected = ["2026-12-20T01:02:03.004Z [night] starting\n", "2026-12-20T01:02:03.004Z [bug-7] triaged\n"];
    expect(out).toEqual(expected);
    expect(readFileSync(nightLogPath("n1", temp.dir), "utf8")).toBe(expected.join(""));
    openRunLog("n1", { runsDir: temp.dir, now: fixed, write: () => undefined })("again");
    expect(readFileSync(nightLogPath("n1", temp.dir), "utf8")).toContain("[night] again");
  });

  it("writes to stdout by default", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    openRunLog("n2", { runsDir: temp.dir, now: fixed })("hello");
    expect(spy).toHaveBeenCalledWith("2026-12-20T01:02:03.004Z [night] hello\n");
  });
});
