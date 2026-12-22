import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeLedger, currentNight, listNightEvents, openLedger } from "../src/ledger/index.js";
import { isNightCommand, LOCK_FILE, lockPathFor, releaseOnExit, takeLock, whyStale, type LockDeps } from "../src/lock.js";
import { tempDir } from "./helpers.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

let temp: ReturnType<typeof tempDir>;
let path: string;

beforeEach(() => {
  temp = tempDir("lock-");
  path = join(temp.dir, LOCK_FILE);
});

afterEach(() => {
  temp.remove();
});

/** Process 100 is a running night, 200 is alive but another program, 300 has no readable command line. */
function fakeDeps(pid: number, at = "2026-12-21T01:00:00.000Z"): LockDeps {
  return {
    pid,
    now: () => new Date(at),
    command: "node src/night.ts --target a/b",
    host: "box",
    alive: (p) => [100, 200, 300].includes(p),
    commandLine: (p) => (p === 100 ? ["node", "--import", "tsx", "src/night.ts"] : p === 200 ? ["bash"] : undefined),
  };
}

const holderOf = (pid: number) => JSON.stringify({ pid, startedAt: "2026-12-21T00:00:00.000Z", command: "x", host: "box" });

describe("takeLock", () => {
  it("creates the lock file with the pid, start time, command line and host, and releases it", () => {
    const taken = takeLock(path, fakeDeps(100));
    expect(taken.ok).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      pid: 100,
      startedAt: "2026-12-21T01:00:00.000Z",
      command: "node src/night.ts --target a/b",
      host: "box",
    });
    if (taken.ok) {
      expect(taken.tookOver).toBeUndefined();
      taken.lock.release();
      taken.lock.release();
    }
    expect(existsSync(path)).toBe(false);
  });

  it("is refused while a running night holds it, and where /proc is missing a live pid is enough", () => {
    writeFileSync(path, holderOf(100));
    expect(takeLock(path, fakeDeps(1))).toEqual({ ok: false, holder: JSON.parse(holderOf(100)) });
    writeFileSync(path, holderOf(300));
    expect(takeLock(path, fakeDeps(1)).ok).toBe(false);
  });

  it.each([
    [999, "not running"],
    [200, "that pid is now another program"],
  ])("takes over a lock held by pid %i (%s)", (pid, why) => {
    writeFileSync(path, holderOf(pid));
    const taken = takeLock(path, fakeDeps(1));
    expect(taken).toMatchObject({ ok: true, tookOver: { pid, why } });
    expect(JSON.parse(readFileSync(path, "utf8")).pid).toBe(1);
  });

  it("takes over an unreadable lock file", () => {
    writeFileSync(path, "");
    expect(takeLock(path, fakeDeps(1))).toMatchObject({ ok: true, tookOver: { pid: 0, why: "unreadable lock file" } });
  });

  it("releases only its own lock", () => {
    const taken = takeLock(path, fakeDeps(1));
    writeFileSync(path, holderOf(100));
    if (taken.ok) {
      taken.lock.release();
    }
    expect(JSON.parse(readFileSync(path, "utf8")).pid).toBe(100);
  });

  it("names the lock file beside the ledger and tells a night's command line", () => {
    expect(lockPathFor(".omega/night.sqlite")).toBe(join(".omega", LOCK_FILE));
    expect(isNightCommand(["node", "/x/node_modules/tsx/dist/cli.mjs", "src/night.ts"])).toBe(true);
    expect(isNightCommand(["node", "dist/night.js"])).toBe(true);
    expect(isNightCommand(["node", "src/night-runner.ts", "test/fixtures/night-fixture.ts"])).toBe(false);
    expect(whyStale(undefined, fakeDeps(1))).toBe("unreadable lock file");
  });
});

describe("releaseOnExit", () => {
  it("releases on SIGTERM and SIGINT and exits 143 or 130, and removes its handlers when done", () => {
    for (const [signal, code] of [
      ["SIGTERM", 143],
      ["SIGINT", 130],
    ] as const) {
      const proc = new EventEmitter() as EventEmitter & { exit: (code: number) => void; codes: number[] };
      proc.codes = [];
      proc.exit = (c) => proc.codes.push(c);
      let released = 0;
      releaseOnExit({ path, info: JSON.parse(holderOf(1)), release: () => released++ }, proc as unknown as NodeJS.Process);
      proc.emit(signal, signal);
      expect(proc.codes).toEqual([code]);
      expect(released).toBe(1);
      expect(proc.listenerCount("SIGTERM") + proc.listenerCount("SIGINT") + proc.listenerCount("exit")).toBe(0);
    }
  });

  it("releases on process exit", () => {
    const proc = new EventEmitter();
    let released = 0;
    releaseOnExit({ path, info: JSON.parse(holderOf(1)), release: () => released++ }, proc as unknown as NodeJS.Process);
    proc.emit("exit", 0);
    expect(released).toBe(1);
  });
});

describe("two nights on one ledger", () => {
  const night = (dir: string) =>
    spawn(process.execPath, ["--import", "tsx", "src/night.ts", "--target", "octocat/hello-world", "--demo", "2", "--demo-dir", dir, "--demo-step-ms", "60000"], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });

  it(
    "refuses the second with exit 3 and no ledger rows while the first runs, and the first releases on SIGTERM",
    async () => {
      const first = night(temp.dir);
      try {
        await new Promise<void>((resolve, reject) => {
          first.stdout.on("data", (chunk: Buffer) => chunk.toString().includes("triage started") && resolve());
          first.on("exit", (code) => reject(new Error(`the first night exited ${code}`)));
        });
        const second = night(temp.dir);
        let stderr = "";
        second.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        const code = await new Promise((resolve) => second.on("exit", resolve));
        expect(code).toBe(3);
        expect(stderr).toContain(`another night is already running on this ledger (pid ${first.pid}, since `);

        const ledger = openLedger(join(temp.dir, "night.sqlite"));
        try {
          const id = currentNight(ledger, "octocat/hello-world")?.id as string;
          // Only the first night's start: a second night would have recorded a resume.
          expect(listNightEvents(ledger, id).map((event) => event.kind)).toEqual(["start"]);
        } finally {
          closeLedger(ledger);
        }
        expect(existsSync(path)).toBe(true);
        first.kill("SIGTERM");
        expect(await new Promise((resolve) => first.on("exit", resolve))).toBe(143);
        expect(existsSync(path)).toBe(false);
      } finally {
        first.kill("SIGKILL");
      }
    },
    30_000,
  );
});
