import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findLeftoverTirion, killLeftoverTirion } from "../src/tirion/procs.js";
import { fencedInstruction, lastJsonBlock, parseFencedAnswer, repairPrompt, type AnswerMode } from "../src/tirion/fenced.js";
import { countPermissions, parseTirionResult } from "../src/tirion/result.js";
import { runTirion, tirionArgs, tirionEnv, type TirionRunOptions } from "../src/tirion/runner.js";
import { checkSchema, type Schema } from "../src/tirion/schema-check.js";
import type { TirionResultFile } from "../src/tirion/result.js";
import { tempDir } from "./helpers.js";

const FAKE = fileURLToPath(new URL("./fixtures/fake-tirion.mjs", import.meta.url));
const COLOR: Schema = {
  type: "object",
  properties: { color: { type: "string" } },
  required: ["color"],
  additionalProperties: false,
};

let temp: ReturnType<typeof tempDir>;
let logs: string[];
let launches: TirionResultFile[];

beforeEach(() => {
  temp = tempDir("tirion-");
  logs = [];
  launches = [];
  writeFileSync(join(temp.dir, "schema.json"), JSON.stringify(COLOR));
});

afterEach(() => temp.remove());

function fencedOrNative(scenario: string, extra: Record<string, unknown> = {}, answerMode?: AnswerMode): TirionRunOptions {
  writeFileSync(join(temp.dir, "fake-tirion.json"), JSON.stringify({ scenario, ...extra }));
  return {
    cwd: temp.dir,
    sessionId: "hs-night-black-1",
    prompt: "the prompt",
    schemaPath: join(temp.dir, "schema.json"),
    ...(answerMode === undefined ? {} : { answerMode }),
    timeoutSec: 30,
    log: (message) => logs.push(message),
    onLaunch: (launch) => launches.push(launch),
    command: process.execPath,
    prefixArgs: [FAKE],
    procRoot: join(temp.dir, "no-proc"),
    hostEnv: { HOME: "/home/x", PATH: process.env.PATH, LANG: "C.UTF-8", GITHUB_TOKEN: "ghp_secret", SONAR_TOKEN: "s" },
  };
}

interface Call {
  argv: string[];
  env: Record<string, string>;
  stdin: string;
}

const calls = (): Call[] =>
  readFileSync(join(temp.dir, "fake-tirion-calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);

const fence = (body: string) => `\`\`\`json\n${body}\n\`\`\``;

describe("runTirion in native mode", () => {
  const options = (scenario: string, extra: Record<string, unknown> = {}) => fencedOrNative(scenario, extra, "native");

  it("returns the schema answer, the cost and the permission count", async () => {
    const result = await runTirion<{ color: string }>(options("success"));
    expect(result).toEqual({
      answer: { color: "blue" },
      sessionId: "hs-night-black-1",
      exitClassification: "success",
      costUsdMicros: 1500,
      permissionDecisions: 1,
      launches: 1,
    });
    expect(launches).toHaveLength(1);
  });

  it("sends the prompt on stdin with the agreed flags and only HOME, PATH and LANG", async () => {
    await runTirion(options("schema", { answer: { color: "red" } }));
    const [call] = calls();
    expect(call?.stdin).toBe("the prompt");
    expect(call?.argv).toContain("--output-schema");
    expect(call?.argv).toContain("allow-and-record");
    expect(call?.argv).not.toContain("--allow-network");
    expect(call?.argv.slice(0, 6)).toEqual(["--prompt", "-", "--session-id", "hs-night-black-1", "--resume-existing", "--in-process"]);
    expect(call?.env.GITHUB_TOKEN).toBeUndefined();
    expect(call?.env.SONAR_TOKEN).toBeUndefined();
    expect(call?.env.HOME).toBe("/home/x");
    expect(call?.env.LANG).toBe("C.UTF-8");
  });

  it("retries once with the same session after exit 75", async () => {
    const result = await runTirion(options("75-then-success"));
    expect(result.launches).toBe(2);
    expect(calls().map((c) => c.argv[3])).toEqual(["hs-night-black-1", "hs-night-black-1"]);
    expect(launches.map((l) => l.exitClassification)).toEqual(["connection_lost", "success"]);
    expect(logs.join("\n")).toContain("lost its model connection (exit 75); retrying once");
  });

  it("throws naming the session and exit code on 143", async () => {
    await expect(runTirion(options("143"))).rejects.toThrow("tirion session hs-night-black-1 exited 143 (terminated): timed out");
    expect(calls()).toHaveLength(1);
  });

  it("throws when the answer breaks the schema", async () => {
    await expect(runTirion(options("bad-answer"))).rejects.toThrow("the answer does not match the schema");
  });

  it("throws when there is no result file", async () => {
    await expect(runTirion(options("no-result"))).rejects.toThrow(
      "tirion session hs-night-black-1 exited 1 without a result file: fake tirion broke",
    );
  });
});

describe("runTirion in fenced mode", () => {
  const options = (texts: string[]) => fencedOrNative("fenced", { texts });

  it("is the default, sends no --output-schema and shows the schema in the prompt", async () => {
    const result = await runTirion<{ color: string }>(options([`Looked.\n\n${fence('{"color":"green"}')}\n`]));
    expect(result).toEqual({
      answer: { color: "green" },
      sessionId: "hs-night-black-1",
      exitClassification: "success",
      costUsdMicros: 1500,
      permissionDecisions: 1,
      launches: 1,
    });
    const [call] = calls();
    expect(call?.argv).not.toContain("--output-schema");
    expect(call?.stdin).toBe(`the prompt\n${fencedInstruction(COLOR)}`);
    expect(call?.stdin).toContain('"additionalProperties": false');
  });

  it("uses the last of two json blocks", async () => {
    const text = `First try:\n${fence('{"color":"red"}')}\nBetter:\n${fence('{"color":"teal"}')}`;
    const result = await runTirion<{ color: string }>(options([text]));
    expect(result.answer).toEqual({ color: "teal" });
  });

  it("repairs a missing block once in the same session, recording both launches", async () => {
    const result = await runTirion<{ color: string }>(options(["I forgot the block.", fence('{"color":"gold"}')]));
    expect(result.answer).toEqual({ color: "gold" });
    expect(result.launches).toBe(2);
    const [first, second] = calls();
    expect(second?.argv[3]).toBe(first?.argv[3]);
    expect(second?.argv).toContain("--resume-existing");
    expect(second?.stdin).toBe(repairPrompt("the answer has no fenced code block tagged json"));
    expect(launches.map((l) => l.costUsdMicros)).toEqual([1500, 1500]);
    expect(logs.join("\n")).toContain("asking once for a repair");
  });

  it("throws naming the session and the error when the repair is invalid too", async () => {
    await expect(runTirion(options([fence('{"colour":"red"}'), fence("{nope")]))).rejects.toThrow(
      /^tirion session hs-night-black-1 gave no usable answer after a repair turn: the json block does not parse/,
    );
    expect(calls()[1]?.stdin).toContain("answer.color is missing; answer.colour is not allowed");
    expect(launches).toHaveLength(2);
  });

  it("returns a valid answer from an incomplete run when allowed, marked and logged", async () => {
    const opts = { ...fencedOrNative("incomplete", { texts: [`Gave up.\n${fence('{"color":"plum"}')}`] }), acceptIncomplete: true };
    const result = await runTirion<{ color: string }>(opts);
    expect(result).toEqual({
      answer: { color: "plum" },
      sessionId: "hs-night-black-1",
      exitClassification: "incomplete",
      costUsdMicros: 1500,
      permissionDecisions: 1,
      launches: 1,
      incomplete: true,
    });
    expect(calls()).toHaveLength(1);
    expect(launches.map((l) => l.exitCode)).toEqual([1]);
    expect(logs.join("\n")).toContain("tirion session hs-night-black-1 exited 1 (incomplete) but gave an answer that matches the schema");
  });

  it("rejects an incomplete run whose answer is invalid, without a repair turn", async () => {
    const opts = { ...fencedOrNative("incomplete", { texts: [fence('{"colour":"red"}')] }), acceptIncomplete: true };
    await expect(runTirion(opts)).rejects.toThrow(
      "tirion session hs-night-black-1 exited 1 (incomplete): the answer does not match the schema: answer.color is missing",
    );
    expect(calls()).toHaveLength(1);
  });

  it("rejects a valid answer from an incomplete run unless allowed", async () => {
    await expect(runTirion(fencedOrNative("incomplete", { texts: [fence('{"color":"plum"}')] }))).rejects.toThrow(
      /^tirion session hs-night-black-1 exited 1 \(incomplete\)$/,
    );
  });

  it("still throws for other non-zero exits when incomplete answers are allowed", async () => {
    await expect(runTirion({ ...fencedOrNative("143"), acceptIncomplete: true })).rejects.toThrow("exited 143 (terminated)");
  });

  it("does not ask for a repair when Tirion itself failed", async () => {
    await expect(runTirion(fencedOrNative("143"))).rejects.toThrow("exited 143 (terminated)");
    expect(calls()).toHaveLength(1);
  });
});

describe("fenced answers", () => {
  it("finds the last json block, ignoring other languages", () => {
    expect(lastJsonBlock("```python\nx = 1\n```")).toBeUndefined();
    expect(lastJsonBlock(`${fence("1")}\n\`\`\`JSON  \n2\n\`\`\`\n\`\`\`text\n3\n\`\`\``)).toBe("2\n");
  });

  it("names why an answer cannot be used", () => {
    expect(parseFencedAnswer("no block", COLOR)).toEqual({ error: "the answer has no fenced code block tagged json" });
    expect(parseFencedAnswer(fence("[1,"), COLOR).error).toMatch(/^the json block does not parse: /);
    expect(parseFencedAnswer(fence('{"color":1}'), COLOR)).toEqual({
      error: "the answer does not match the schema: answer.color must be a string",
    });
    expect(parseFencedAnswer(fence('{"color":"x"}'), COLOR)).toEqual({ answer: { color: "x" } });
  });

  it("reads final_text from the result file", () => {
    const file = JSON.stringify({ exit_code: 0, final_text: fence('{"color":"x"}'), structured_output: { color: "y" } });
    expect(parseTirionResult(file, COLOR, "fenced").answer).toEqual({ color: "x" });
    expect(parseTirionResult(file, COLOR).answer).toEqual({ color: "y" });
    expect(parseTirionResult(JSON.stringify({}), COLOR, "fenced").answerError).toBe(
      "the answer has no fenced code block tagged json",
    );
  });
});

describe("tirion command and environment", () => {
  it("leaves out --output-schema without a schema path", () => {
    expect(tirionArgs("s", undefined, "/r.json", 900)).not.toContain("--output-schema");
  });

  it("builds the command line", () => {
    expect(tirionArgs("s", "/a/b.json", "/r.json", 900)).toEqual([
      "--prompt", "-", "--session-id", "s", "--resume-existing", "--in-process",
      "--output-schema", "@/a/b.json", "--format", "result-json", "--result-file", "/r.json",
      "--prompt-permission-mode", "allow-and-record", "--timeout", "900", "-q",
    ]);
  });

  it("passes only HOME, PATH and LANG", () => {
    expect(tirionEnv({ HOME: "/h", PATH: "/bin", GITHUB_TOKEN: "x", SONAR_TOKEN: "y", USER: "u" })).toEqual({
      HOME: "/h",
      PATH: "/bin",
    });
  });
});

describe("parseTirionResult", () => {
  it("rejects a file that is not JSON", () => {
    expect(() => parseTirionResult("nope", COLOR)).toThrow("tirion result file is not JSON");
  });

  it("reports Tirion's own schema error and defaults missing fields", () => {
    expect(parseTirionResult(JSON.stringify({ structured_output_error: { why: "bad" } }), COLOR)).toEqual({
      sessionId: "",
      exitCode: -1,
      exitClassification: "unknown",
      costUsdMicros: 0,
      permissionDecisions: 0,
      answerError: '{"why":"bad"}',
    });
  });

  it("counts permissions in the shapes Tirion may use", () => {
    expect(countPermissions([1, 2])).toBe(2);
    expect(countPermissions({ decisions: [1] })).toBe(1);
    expect(countPermissions({ count: 3 })).toBe(3);
    expect(countPermissions(null)).toBe(0);
  });
});

describe("checkSchema", () => {
  const schema: Schema = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["a", "b"] },
      n: { type: "integer" },
      xs: { type: "array", items: { type: "number" } },
      free: {},
    },
    required: ["kind"],
    additionalProperties: false,
  };

  it("accepts a valid value", () => {
    expect(checkSchema({ kind: "a", n: 2, xs: [1.5], free: null }, schema)).toEqual([]);
  });

  it("names every problem", () => {
    expect(checkSchema({ n: 1.5, xs: "no", extra: 1 }, schema)).toEqual([
      "answer.kind is missing",
      "answer.n must be an integer",
      "answer.xs must be an array",
      "answer.extra is not allowed",
    ]);
    expect(checkSchema({ kind: "c", xs: ["s"] }, schema)).toEqual([
      'answer.kind must be one of "a", "b"',
      "answer.xs[0] must be a number",
    ]);
    expect(checkSchema([], schema)).toEqual(["answer must be an object"]);
  });
});

describe("leftover tirion processes", () => {
  function fakeProc(): string {
    const root = join(temp.dir, "proc");
    const add = (pid: string, argv: string[] | null) => {
      mkdirSync(join(root, pid), { recursive: true });
      if (argv !== null) {
        writeFileSync(join(root, pid, "cmdline"), `${argv.join("\0")}\0`);
      }
    };
    add("101", ["/usr/bin/tirion", "--prompt", "-", "--session-id", "hs-1", "--in-process"]);
    add("102", ["/usr/bin/tirion", "--session-id", "hs-2"]);
    add("103", ["/usr/bin/node", "/x/fake-tirion.mjs", "--session-id", "hs-1"]);
    add("104", ["/usr/bin/vim", "--session-id", "hs-1"]);
    add("105", null);
    add(String(process.pid), ["/usr/bin/tirion", "--session-id", "hs-1"]);
    mkdirSync(join(root, "self"));
    return root;
  }

  it("finds only tirion processes of the session, never itself", () => {
    expect(findLeftoverTirion("hs-1", fakeProc()).map((p) => p.pid)).toEqual([101, 103]);
  });

  it("is empty when there is no /proc", () => {
    expect(findLeftoverTirion("hs-1", join(temp.dir, "missing"))).toEqual([]);
  });

  it("kills them and logs what it killed, or why it could not", () => {
    const root = fakeProc();
    const killed: number[] = [];
    const log: string[] = [];
    const result = killLeftoverTirion("hs-1", (m) => log.push(m), root, (pid) => {
      if (pid === 103) {
        throw new Error("EPERM");
      }
      killed.push(pid);
    });
    expect(result.map((p) => p.pid)).toEqual([101]);
    expect(killed).toEqual([101]);
    expect(log).toEqual(["killed leftover tirion 101 of session hs-1", "could not kill leftover tirion 103: EPERM"]);
  });
});
