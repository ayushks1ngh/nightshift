import { checkSchema, type Schema } from "./schema-check.js";

/** `native`: Tirion's `--output-schema`. `fenced`: a ```json block at the end of the answer, checked by our code. */
export type AnswerMode = "native" | "fenced";

/** Either the schema-checked answer, or why there is none. */
export type Checked = { answer: unknown; error?: undefined } | { answer?: undefined; error: string };

// A fence opening with ```json at the start of a line, up to the next closing ``` line.
const JSON_BLOCK = /^```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/gim;

/** The body of the last fenced `json` block in `text`, or undefined when there is none. */
export function lastJsonBlock(text: string): string | undefined {
  return [...text.matchAll(JSON_BLOCK)].at(-1)?.[1];
}

/** Checks `value` against `schema`. */
export function checkAnswer(value: unknown, schema: Schema): Checked {
  const problems = checkSchema(value, schema);
  return problems.length === 0 ? { answer: value } : { error: `the answer does not match the schema: ${problems.join("; ")}` };
}

/** Takes the last fenced `json` block of `text`, parses it and checks it against `schema`. */
export function parseFencedAnswer(text: string, schema: Schema): Checked {
  const block = lastJsonBlock(text);
  if (block === undefined) {
    return { error: "the answer has no fenced code block tagged json" };
  }
  let value: unknown;
  try {
    value = JSON.parse(block);
  } catch (error) {
    return { error: `the json block does not parse: ${(error as Error).message}` };
  }
  return checkAnswer(value, schema);
}

/** Appended to the prompt in `fenced` mode: how to end the answer, with the schema inline. */
export function fencedInstruction(schema: Schema): string {
  return [
    "",
    "## Answer format",
    "",
    "Finish your answer with exactly one fenced code block tagged `json`, containing one JSON object that matches this JSON Schema. Put nothing after that block.",
    "",
    "```json-schema",
    JSON.stringify(schema, null, 2),
    "```",
    "",
  ].join("\n");
}

/** The one repair turn in the same session: the exact error, and a request for only the block. */
export function repairPrompt(error: string): string {
  return (
    `Your answer could not be used: ${error}\n\n` +
    "Reply with only the corrected fenced code block tagged `json`, containing one JSON object that matches the schema given earlier. No other text."
  );
}
