// Stop a real night with a signal, run it again, and check how the ledger and both reports tell a stop from a kill.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, listNightEvents, listNights, openLedger, type NightEvent } from "../src/ledger/index.js";
import { onStopSignal, tellStopSignal } from "../src/stop-signal.js";
import { tempDir } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let temp: ReturnType<typeof tempDir>;

beforeEach(() => {
  temp = tempDir("stop-");
});

afterEach(() => {
  temp.remove();
});

function startNight(stepMs: number) {
  const args = ["--import", "tsx", "src/night.ts", "--target", "octocat/hello-world", "--demo", "1", "--demo-dir", temp.dir, "--demo-step-ms", String(stepMs)];
  const proc = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<number | NodeJS.Signals | null>((resolve) => proc.on("exit", (code, signal) => resolve(code ?? signal)));
  return { proc, exited };
}

/** Starts a night that hangs in its first step, and sends it `signal`; resolves to how it exited. */
async function interrupt(signal: NodeJS.Signals) {
  const { proc, exited } = startNight(60_000);
  try {
    await new Promise<void>((resolve, reject) => {
      proc.stdout.on("data", (chunk: Buffer) => chunk.toString().includes("triage started") && resolve());
      void exited.then((how) => reject(new Error(`the night exited (${how}) before its first step`)));
    });
    proc.kill(signal);
    return await exited;
  } finally {
    proc.kill("SIGKILL");
  }
}

function readNight(): { id: string; events: NightEvent[] } {
  const ledger = openLedger(join(temp.dir, "night.sqlite"));
  try {
    const id = listNights(ledger)[0]?.id as string;
    return { id, events: listNightEvents(ledger, id) };
  } finally {
    closeLedger(ledger);
  }
}

const reports = (id: string) => ["html", "md"].map((ext) => readFileSync(join(temp.dir, "runs", id, `morning-report.${ext}`), "utf8")) as [string, string];

describe("a real night and signals", () => {
  it.each([
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)(
    "records %s as a stop on purpose, and the reports say when it was resumed",
    async (signal, code) => {
      expect(await interrupt(signal)).toBe(code);
      const stopped = readNight();
      expect(stopped.events.map(({ kind, signal: by }) => [kind, by])).toEqual([["start", undefined], ["stopped", signal]]);
      const log = readFileSync(join(temp.dir, "runs", stopped.id, "night-shift.log"), "utf8");
      expect(log).toContain(`[night] stopped by ${signal}; the same command resumes the night`);

      expect(await startNight(1).exited).toBe(0);
      const { id, events } = readNight();
      expect(events.map((e) => e.kind)).toEqual(["start", "stopped", "resume", "end"]);
      const resumedAt = (events[2] as NightEvent).at.slice(11, 16);
      const [html, md] = reports(id);
      expect(html).toContain(`stopped by ${signal}, resumed ${resumedAt} UTC`);
      expect(html).toContain('<line class="stop"');
      expect(html).not.toMatch(/killed once|<line class="kill"/);
      expect(md).toContain(`- Stopped on purpose, not a crash: stopped by ${signal}, resumed ${resumedAt} (UTC)`);
      expect(md).toContain("- Resumes after a crash: 0 (of 1 resumes in all)");
    },
    30_000,
  );

  it("has no record of SIGKILL, and still calls it a kill", async () => {
    expect(await interrupt("SIGKILL")).toBe("SIGKILL");
    expect(readNight().events.map((e) => e.kind)).toEqual(["start"]);

    expect(await startNight(1).exited).toBe(0);
    const { id, events } = readNight();
    expect(events.map((e) => e.kind)).toEqual(["start", "resume", "end"]);
    const [html, md] = reports(id);
    expect(html).toContain("killed once, resumed cleanly");
    expect(html).toContain('<line class="kill"');
    expect(html).not.toMatch(/stopped by SIG|<line class="stop"/);
    expect(md).toContain("- Resumes after a crash: 1 (of 1 resumes in all)");
    expect(md).not.toContain("Stopped on purpose");
  }, 30_000);
});

describe("tellStopSignal", () => {
  it("tells every listener until it is removed, and a listener that fails stops nobody", () => {
    const heard: string[] = [];
    const lines: string[] = [];
    const removeBad = onStopSignal(() => {
      throw new Error("database is locked");
    });
    const removeGood = onStopSignal((signal) => void heard.push(signal));
    tellStopSignal("SIGINT", (line) => lines.push(line));
    expect(heard).toEqual(["SIGINT"]);
    expect(lines).toEqual([expect.stringMatching(/^\S+Z \[night\] could not record the stop by SIGINT: database is locked\n$/)]);
    removeBad();
    removeGood();
    tellStopSignal("SIGTERM", (line) => lines.push(line));
    expect(heard).toHaveLength(1);
    expect(lines).toHaveLength(1);
  });
});
