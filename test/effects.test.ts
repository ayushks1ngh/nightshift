import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openJournal, runEffectOnce, type Journal } from "../src/omega/effects.js";

let dir: string;
let journal: Journal & { close(): void };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "effects-"));
  journal = await openJournal(join(dir, "nested", "journal.sqlite"));
});

afterEach(() => {
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("runEffectOnce", () => {
  it("runs the handler once and replays its result after that", async () => {
    const keys: string[] = [];
    const effect = {
      taskId: "night/bug-1",
      stepId: "open-pr",
      handler: ({ idempotencyKey }: { idempotencyKey: string }) => {
        keys.push(idempotencyKey);
        return { pr: 7 };
      },
    };
    expect(await runEffectOnce(journal, effect)).toEqual({ result: { pr: 7 }, replayed: false });
    expect(await runEffectOnce(journal, effect)).toEqual({ result: { pr: 7 }, replayed: true });
    expect(keys).toEqual(["night/bug-1/open-pr"]);
  });

  it("remembers across reopening the journal file", async () => {
    let calls = 0;
    const effect = { taskId: "t", stepId: "push", handler: () => ++calls };
    await runEffectOnce(journal, effect);
    journal.close();
    journal = await openJournal(join(dir, "nested", "journal.sqlite"));
    expect(await runEffectOnce(journal, effect)).toEqual({ result: 1, replayed: true });
    expect(calls).toBe(1);
  });

  it("keeps different tasks and steps apart", async () => {
    let calls = 0;
    const handler = () => ++calls;
    await runEffectOnce(journal, { taskId: "a", stepId: "push", handler });
    await runEffectOnce(journal, { taskId: "b", stepId: "push", handler });
    await runEffectOnce(journal, { taskId: "a", stepId: "open-pr", handler });
    expect(calls).toBe(3);
  });

  it("stores undefined as null", async () => {
    const result = await runEffectOnce(journal, { taskId: "t", stepId: "nothing", handler: () => null });
    expect(result).toEqual({ result: null, replayed: false });
  });

  it("throws with the reason when the handler fails, and runs it again next time", async () => {
    const keys: string[] = [];
    const effect = {
      taskId: "t",
      stepId: "flaky",
      claimLeaseMs: 60_000,
      handler: ({ idempotencyKey }: { idempotencyKey: string }) => {
        keys.push(idempotencyKey);
        if (keys.length < 3) {
          throw new Error(`GitHub said 502 (${keys.length})`);
        }
        return "ok";
      },
    };
    await expect(runEffectOnce(journal, effect)).rejects.toThrow(/effect flaky of t failed: .*GitHub said 502 \(1\)/);
    await expect(runEffectOnce(journal, effect)).rejects.toThrow(/GitHub said 502 \(2\)/);
    expect(await runEffectOnce(journal, effect)).toEqual({ result: "ok", replayed: false });
    expect(await runEffectOnce(journal, effect)).toEqual({ result: "ok", replayed: true });
    expect(keys).toEqual(["t/flaky", "t/flaky", "t/flaky"]);
  });
});
