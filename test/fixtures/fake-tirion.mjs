// Stands in for `tirion` in tests. Reads its scenario from `fake-tirion.json` in the working
// directory, appends each call (argv, env, stdin) to `fake-tirion-calls.jsonl`, writes a
// result-json file to --result-file, and exits with the scenario's code.
//
// Scenarios: "success" (plain answer), "schema" (answer from fake-tirion.json), "75-then-success",
// "143", "bad-answer" (answer that breaks the schema), "no-result" (exit 1, no file), "hang",
// "fenced" (no structured_output; final_text is `texts[n]` on the n-th call, the last one after that),
// "incomplete" (exit 1 classified `incomplete`, final_text is `texts[0]`),
// "quota" (exit 1, quota error and `claude_limit` with `resetsAtMs`; without it, only the error text),
// "quota-then-success" ("quota" on the first call, "success" after).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setInterval } from "node:timers";

const argv = process.argv.slice(2);
const flag = (name) => argv[argv.indexOf(name) + 1];
const config = existsSync("fake-tirion.json") ? JSON.parse(readFileSync("fake-tirion.json", "utf8")) : {};
const scenario = config.scenario ?? "success";
const stdin = readFileSync(0, "utf8");
appendFileSync("fake-tirion-calls.jsonl", `${JSON.stringify({ argv, env: process.env, stdin })}\n`);
const calls = readFileSync("fake-tirion-calls.jsonl", "utf8").trim().split("\n").length;

const sessionId = flag("--session-id");
const write = (exitCode, extra) =>
  writeFileSync(
    flag("--result-file"),
    JSON.stringify({
      schema_version: 1,
      session_id: sessionId,
      exit_code: exitCode,
      exit_classification: exitCode === 0 ? "success" : exitCode === 75 ? "connection_lost" : "terminated",
      final_text: "done",
      permissions: [{ tool: "shell", action: "allow" }],
      // Like Tirion: `turn` is this run's own cost, `session` the running total of every run so far.
      usage: { turn: { estimated_usd_micros: config.cost ?? 1500 }, session: { estimated_usd_micros: (config.cost ?? 1500) * calls } },
      ...extra,
    }),
  );

if (scenario === "quota" || (scenario === "quota-then-success" && calls === 1)) {
  const limit = config.resetsAtMs === undefined ? {} : { claude_limit: { kind: "five_hour", resets_at_ms: config.resetsAtMs } };
  write(1, { exit_classification: "error", error: config.error ?? "quota exhausted; resets in 3h 44m (2026-12-21 02:00)", ...limit });
  process.exit(1);
} else if (scenario === "hang") {
  setInterval(() => undefined, 60_000);
} else if (scenario === "no-result") {
  process.stderr.write("fake tirion broke\n");
  process.exit(1);
} else if (scenario === "143") {
  write(143, { error: "timed out" });
  process.exit(143);
} else if (scenario === "75-then-success" && calls === 1) {
  write(75, { error: "connection lost" });
  process.exit(75);
} else if (scenario === "incomplete") {
  write(1, { exit_classification: "incomplete", final_text: (config.texts ?? ["done"])[0] });
  process.exit(1);
} else if (scenario === "fenced") {
  const texts = config.texts ?? ["done"];
  write(0, { final_text: texts[Math.min(calls, texts.length) - 1] });
} else if (scenario === "bad-answer") {
  write(0, { structured_output: { nope: true } });
} else {
  write(0, { structured_output: scenario === "schema" || config.answer ? config.answer : { color: "blue" } });
}
