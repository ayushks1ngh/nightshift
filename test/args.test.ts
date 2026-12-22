import { describe, expect, it } from "vitest";
import { deadlineFrom, parseArgs } from "../src/args.js";

describe("parseArgs", () => {
  it("accepts --target owner/repo", () => {
    expect(parseArgs(["--target", "octocat/hello-world"])).toEqual({
      ok: true,
      args: { target: "octocat/hello-world", owner: "octocat", repo: "hello-world", limit: 10 },
    });
  });

  it("accepts --limit <n>", () => {
    expect(parseArgs(["--limit", "5", "--target", "ayushks1ngh/black"])).toEqual({
      ok: true,
      args: { target: "ayushks1ngh/black", owner: "ayushks1ngh", repo: "black", limit: 5 },
    });
  });

  it("accepts --demo <n> in either order", () => {
    const args = { target: "octocat/hello-world", owner: "octocat", repo: "hello-world", demo: 3, limit: 10 };
    expect(parseArgs(["--target", "octocat/hello-world", "--demo", "3"])).toEqual({ ok: true, args });
    expect(parseArgs(["--demo", "3", "--target", "octocat/hello-world"])).toEqual({ ok: true, args });
  });

  it("accepts --demo-dir <path> and --demo-step-ms <n> with --demo", () => {
    const args = { target: "a/b", owner: "a", repo: "b", demo: 3, limit: 10, demoDir: "/tmp/plug", demoStepMs: 500 };
    expect(parseArgs(["--target", "a/b", "--demo", "3", "--demo-dir", "/tmp/plug", "--demo-step-ms", "500"])).toEqual({ ok: true, args });
  });

  it("accepts --backtest, --until and --hours", () => {
    const base = { target: "a/b", owner: "a", repo: "b", limit: 20 };
    expect(parseArgs(["--target", "a/b", "--backtest", "--limit", "20"])).toEqual({ ok: true, args: { ...base, backtest: true } });
    expect(parseArgs(["--target", "a/b", "--limit", "20", "--until", "06:30"])).toEqual({ ok: true, args: { ...base, until: "06:30" } });
    expect(parseArgs(["--target", "a/b", "--limit", "20", "--hours", "6.5"])).toEqual({ ok: true, args: { ...base, hours: 6.5 } });
  });

  it("accepts --until or --hours with --backtest", () => {
    const base = { target: "a/b", owner: "a", repo: "b", limit: 10, backtest: true };
    expect(parseArgs(["--target", "a/b", "--backtest", "--hours", "6"])).toEqual({ ok: true, args: { ...base, hours: 6 } });
    expect(parseArgs(["--target", "a/b", "--backtest", "--until", "06:30"])).toEqual({ ok: true, args: { ...base, until: "06:30" } });
  });

  it("accepts --fresh and --ledger <path>", () => {
    const base = { target: "a/b", owner: "a", repo: "b", limit: 10 };
    expect(parseArgs(["--target", "a/b", "--fresh", "--ledger", "/tmp/scratch.sqlite"])).toEqual({
      ok: true,
      args: { ...base, fresh: true, ledger: "/tmp/scratch.sqlite" },
    });
    expect(parseArgs(["--target", "a/b", "--fresh"])).toEqual({ ok: true, args: { ...base, fresh: true } });
    expect(parseArgs(["--target", "a/b", "--no-skeptic"])).toEqual({ ok: true, args: { ...base, noSkeptic: true } });
  });

  it("accepts --backtest --mine-only --fresh --ledger <path>, the miner check of a new target", () => {
    expect(parseArgs(["--target", "a/b", "--backtest", "--mine-only", "--fresh", "--ledger", "/tmp/x.sqlite"])).toEqual({
      ok: true,
      args: { target: "a/b", owner: "a", repo: "b", limit: 10, backtest: true, mineOnly: true, fresh: true, ledger: "/tmp/x.sqlite" },
    });
    expect(parseArgs(["--target", "a/b", "--backtest", "--ledger", "/tmp/x.sqlite"])).toEqual({
      ok: true,
      args: { target: "a/b", owner: "a", repo: "b", limit: 10, backtest: true, ledger: "/tmp/x.sqlite" },
    });
  });

  it("accepts dots and underscores in the repository name", () => {
    const result = parseArgs(["--target", "my-org/repo_name.js"]);
    expect(result.ok).toBe(true);
  });

  it.each([
    [[], "missing --target owner/repo"],
    [["--target"], "--target needs a value like owner/repo"],
    [["--target", "--other"], "--target needs a value like owner/repo"],
    [["--verbose"], 'unknown argument "--verbose"'],
    [["octocat/hello-world"], 'unknown argument "octocat/hello-world"'],
    [["--target", "a/b", "--target", "c/d"], "--target was given more than once"],
    [["--target", "octocat"], 'target "octocat" must look like owner/repo'],
    [["--target", "a/b/c"], 'target "a/b/c" must look like owner/repo'],
    [["--target", "/repo"], 'target "/repo" has an invalid owner ""'],
    [["--target", "-bad/repo"], 'target "-bad/repo" has an invalid owner "-bad"'],
    [["--target", "bad--owner/repo"], 'target "bad--owner/repo" has an invalid owner "bad--owner"'],
    [["--target", "owner/"], 'target "owner/" has an invalid repository name ""'],
    [["--target", "owner/re po"], 'target "owner/re po" has an invalid repository name "re po"'],
    [["--target", "owner/.."], 'target "owner/.." has an invalid repository name ".."'],
    [["--target", "owner/."], 'target "owner/." has an invalid repository name "."'],
    [["--demo", "3"], "missing --target owner/repo"],
    [["--target", "a/b", "--demo"], "--demo needs a number of bugs"],
    [["--target", "a/b", "--demo", "1", "--demo", "2"], "--demo was given more than once"],
    [["--target", "a/b", "--demo", "0"], '--demo "0" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "101"], '--demo "101" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "2.5"], '--demo "2.5" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "-1"], '--demo "-1" must be a whole number from 1 to 100'],
    [["--target", "nope", "--demo", "1"], 'target "nope" must look like owner/repo'],
    [["--target", "a/b", "--limit"], "--limit needs a number of bugs"],
    [["--target", "a/b", "--limit", "0"], '--limit "0" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--limit", "x", "--demo", "2"], '--limit "x" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--until", "6:30"], '--until "6:30" must be a 24-hour local time like 06:30'],
    [["--target", "a/b", "--until", "24:00"], '--until "24:00" must be a 24-hour local time like 06:30'],
    [["--target", "a/b", "--until"], "--until needs a local time like 06:30"],
    [["--target", "a/b", "--hours", "0"], '--hours "0" must be a number of hours above 0 and at most 24'],
    [["--target", "a/b", "--hours", "25"], '--hours "25" must be a number of hours above 0 and at most 24'],
    [["--target", "a/b", "--hours", "x"], '--hours "x" must be a number of hours above 0 and at most 24'],
    [["--target", "a/b", "--hours", "6", "--until", "06:00"], "give --until or --hours, not both"],
    [["--target", "a/b", "--backtest", "--backtest"], "--backtest was given more than once"],
    [["--target", "a/b", "--backtest", "--mine-only", "--hours", "6"], "--mine-only runs no bug; --until and --hours are for a night or a backtest that does"],
    [["--target", "a/b", "--backtest", "--hours", "6", "--until", "06:00"], "give --until or --hours, not both"],
    [["--target", "a/b", "--backtest", "--demo", "2"], "--demo and --backtest cannot be used together"],
    [["--target", "a/b", "--fresh", "--fresh"], "--fresh was given more than once"],
    [["--target", "a/b", "--ledger"], "--ledger needs a path to a ledger file"],
    [["--target", "a/b", "--mine-only"], "--mine-only is for --backtest"],
    [["--target", "a/b", "--backtest", "--mine-only", "--mine-only"], "--mine-only was given more than once"],
    [["--target", "a/b", "--demo", "2", "--mine-only"], "--mine-only is for --backtest"],
    [["--target", "a/b", "--demo", "2", "--ledger", "x.sqlite"], "--fresh and --ledger are for a live night; --demo keeps its own ledger"],
    [["--target", "a/b", "--backtest", "--no-skeptic"], "--no-skeptic is for a live night, not --backtest or --demo"],
    [["--target", "a/b", "--demo", "2", "--no-skeptic"], "--no-skeptic is for a live night, not --backtest or --demo"],
    [["--target", "a/b", "--demo-dir", "/tmp/plug"], "--demo-dir and --demo-step-ms are for --demo"],
    [["--target", "a/b", "--demo-step-ms", "5"], "--demo-dir and --demo-step-ms are for --demo"],
    [["--target", "a/b", "--demo", "2", "--demo-step-ms", "0"], '--demo-step-ms "0" must be a whole number from 1 to 60000'],
    [["--target", "a/b", "--demo", "2", "--demo-dir"], "--demo-dir needs a folder for the demo's state"],
  ])("rejects %j", (argv, error) => {
    expect(parseArgs(argv)).toEqual({ ok: false, error });
  });
});

describe("deadlineFrom", () => {
  const now = new Date(2026, 11, 20, 23, 0);

  it("is the next occurrence of a local time: tomorrow once it has passed today", () => {
    expect(deadlineFrom({ until: "06:30" }, now)).toEqual(new Date(2026, 11, 21, 6, 30));
    expect(deadlineFrom({ until: "23:30" }, now)).toEqual(new Date(2026, 11, 20, 23, 30));
    expect(deadlineFrom({ until: "23:00" }, now)).toEqual(new Date(2026, 11, 21, 23, 0));
  });

  it("is a number of hours from now, or nothing", () => {
    expect(deadlineFrom({ hours: 6.5 }, now)).toEqual(new Date(2026, 11, 21, 5, 30));
    expect(deadlineFrom({}, now)).toBeUndefined();
  });
});
