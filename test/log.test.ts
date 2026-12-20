import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLine, log } from "../src/log.js";

const fixed = () => new Date("2026-12-20T01:02:03.004Z");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("formatLine", () => {
  it("uses the bug id when given", () => {
    expect(formatLine("reproduced", "bug-42", fixed)).toBe("2026-12-20T01:02:03.004Z [bug-42] reproduced");
  });

  it("falls back to night without a bug id", () => {
    expect(formatLine("starting", undefined, fixed)).toBe("2026-12-20T01:02:03.004Z [night] starting");
  });

  it("falls back to night for an empty bug id", () => {
    expect(formatLine("starting", "", fixed)).toBe("2026-12-20T01:02:03.004Z [night] starting");
  });

  it("uses the system clock by default", () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.000Z") });
    try {
      expect(formatLine("hello")).toBe("2026-01-01T00:00:00.000Z [night] hello");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("log", () => {
  it("writes one line to the given writer", () => {
    const lines: string[] = [];
    log("fixed", { bugId: "bug-7", now: fixed, write: (text) => lines.push(text) });
    expect(lines).toEqual(["2026-12-20T01:02:03.004Z [bug-7] fixed\n"]);
  });

  it("writes to stdout by default", () => {
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    log("hello", { now: fixed });
    expect(spy).toHaveBeenCalledWith("2026-12-20T01:02:03.004Z [night] hello\n");
  });
});
