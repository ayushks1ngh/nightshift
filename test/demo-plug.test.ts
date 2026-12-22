import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { formatVerdict, plugMoment, runDemoPlug, verdict, type BugRecord } from "../src/demo-plug.js";
import { STEP_NAMES, type StepName } from "../src/omega/bug-workflow.js";
import { tempDir } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const runs = (n: number, extra: Partial<Record<StepName, number>> = {}) =>
  ({ ...Object.fromEntries(STEP_NAMES.map((step) => [step, n])), ...extra }) as Record<StepName, number>;

const bug = (id: string, done: StepName[], over: Partial<BugRecord> = {}): BugRecord => ({
  id,
  state: "pr_open",
  done,
  runs: runs(1),
  prs: 1,
  ...over,
});

describe("verdict", () => {
  const before = [bug("demo-1", [...STEP_NAMES]), bug("demo-2", ["triage"], { state: "triaged" }), bug("demo-3", [], { state: "queued" })];

  it("passes when every step finished before the kill ran once, one PR each, all at pr_open", () => {
    // The step the kill interrupted ran again; that is expected and not judged.
    const end = [bug("demo-1", []), bug("demo-2", [], { runs: runs(1, { reproduce: 2 }) }), bug("demo-3", [])];
    const result = verdict(before, end);
    expect(result.ok).toBe(true);
    expect(result.rows.map((row) => row.ok)).toEqual([true, true, true]);
    expect(formatVerdict(result)).toBe(
      [
        "bug     finished before the kill                              ran once  PRs  state",
        "demo-1  triage reproduce verify locate fix challenge publish  ✓         1 ✓  pr_open ✓",
        "demo-2  triage                                                ✓         1 ✓  pr_open ✓",
        "demo-3  (none)                                                ✓         1 ✓  pr_open ✓",
        "",
        "PASS: nothing that finished before the kill ran again, one PR per bug, every bug at pr_open",
      ].join("\n"),
    );
  });

  it("fails when a finished step ran again, a PR was opened twice, or a bug did not reach pr_open", () => {
    const end = [bug("demo-1", [], { runs: runs(1, { verify: 2 }) }), bug("demo-2", [], { prs: 2 }), bug("demo-3", [], { state: "stopped" })];
    const result = verdict(before, end);
    expect(result.ok).toBe(false);
    expect(result.rows.map((row) => [row.ok, row.ranAgain])).toEqual([
      [false, ["verify"]],
      [false, []],
      [false, []],
    ]);
    const text = formatVerdict(result);
    expect(text).toContain("✗ verify");
    expect(text).toContain("2 ✗");
    expect(text).toContain("stopped ✗");
    expect(text.split("\n").at(-1)).toBe("FAIL: see the ✗ above");
  });

  it("fails when a bug is missing at the end, or there are no bugs", () => {
    const result = verdict(before, [bug("demo-1", []), bug("demo-2", [])]);
    expect(result.ok).toBe(false);
    expect(result.rows[2]).toMatchObject({ state: "missing", prs: 0, ranAgain: [], ok: false });
    expect(verdict([], []).ok).toBe(false);
  });
});

describe("plugMoment", () => {
  const line = (bugId: string, message: string) => `2026-12-21T10:00:00.000Z [${bugId}] ${message}`;

  it("is bug 2's step once bug 1 has finished and bug 2 has finished a step and started the next", () => {
    const lines = [line("demo-1", "publish done, now pr_open"), line("demo-1", "workflow ended at pr_open"), line("demo-2", "triage started")];
    expect(plugMoment(lines)).toBeUndefined();
    lines.push(line("demo-2", "triage done, now triaged"));
    expect(plugMoment(lines)).toBeUndefined();
    lines.push(line("demo-2", "reproduce started"));
    expect(plugMoment(lines)).toBe("reproduce");
    expect(plugMoment(lines.slice(2))).toBeUndefined();
  });
});

describe("runDemoPlug", () => {
  it(
    "kills a demo night mid-step, refuses a second start, resumes it, and passes",
    async () => {
      const temp = tempDir("demo-plug-");
      const out: string[] = [];
      try {
        const code = await runDemoPlug({ dir: temp.dir, stepMs: 700, cwd: ROOT, out: (text) => out.push(text) });
        const text = out.join("");
        expect(code, text).toBe(0);
        expect(text).toContain("lock check: a second start was refused with exit 3 ✓");
        expect(text).toMatch(/pulled the plug at \S+ during demo-2 (reproduce|verify|locate|fix|publish)\n/);
        expect(text).toMatch(/started the same night again: took over a stale lock from pid \d+ \(not running\)/);
        expect(text).toContain("PASS: nothing that finished before the kill ran again");
      } finally {
        temp.remove();
      }
    },
    90_000,
  );

  it("fails with a reason when the night cannot start", async () => {
    const temp = tempDir("demo-plug-bad-");
    const out: string[] = [];
    try {
      expect(await runDemoPlug({ dir: temp.dir, cwd: temp.dir, out: (text) => out.push(text) })).toBe(1);
      expect(out.join("")).toMatch(/FAIL: the night exited \(1\) while waiting for the night to start/);
    } finally {
      temp.remove();
    }
  }, 30_000);
});
