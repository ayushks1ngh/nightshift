import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type PromptName = "triage" | "reproduce" | "retry" | "fix" | "fix-retry" | "fix-gate" | "skeptic" | "fix-skeptic";
export type SchemaName = "triage" | "reproduce" | "fix" | "skeptic";

export const promptPath = (name: PromptName) => fileURLToPath(new URL(`./prompts/${name}.md`, import.meta.url));
export const schemaPath = (name: SchemaName) => fileURLToPath(new URL(`./schemas/${name}.json`, import.meta.url));

/**
 * Makes report text safe to put between `<bug-report>` tags: a report cannot close the tag early
 * or open a new one, so everything it says stays inside the data block.
 */
export function fenceUntrusted(text: string): string {
  return text.replace(/<(\/?)(bug-report)/gi, "&lt;$1$2");
}

/**
 * Fills `{{name}}` placeholders in one pass, so text inside a value (even `{{...}}`) is never
 * expanded again. Throws for a placeholder without a value.
 */
export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) {
      throw new Error(`prompt placeholder {{${key}}} has no value`);
    }
    return value;
  });
}

/** Reads a prompt template and fills it. Report fields (`title`, `body`, `url`) are fenced. */
export function buildPrompt(name: PromptName, values: Readonly<Record<string, string>>): string {
  const safe = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, ["title", "body", "url"].includes(key) ? fenceUntrusted(value) : value]),
  );
  return fill(readFileSync(promptPath(name), "utf8"), safe);
}
