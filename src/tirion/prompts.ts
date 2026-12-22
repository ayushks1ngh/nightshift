import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TargetConfig } from "../target/config.js";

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

/** What the reproduce prompt says about the `style` and `regression` areas, for a target with a preview style (D41, D46). */
export const PREVIEW_AREA_NOTE =
  " (`style` means the output is valid and stable but formatted wrongly; `regression` means the stable output changed by accident in a recent release, so the test formats without preview and asserts the earlier stable output)";

/** What the fix prompt says the checker adds for a target with a preview style (D41, D46). */
export const PREVIEW_FIX_CHECKS =
  " When triage called the bug a `style` bug, it also checks that the frozen test turns preview on, and that the rest of the suite without preview has exactly the results it had before (the stable output did not change). When triage called it a `regression`, the frozen test runs without preview and your fix restores the earlier stable output for its input; the rest of the suite without preview must still have exactly the results it had before.";

/**
 * The prompt values that come from the target: its name, its rules and its own words. The preview
 * notes are there only for a target with a preview style, since only then does the checker run them (D57).
 */
export function targetValues(config: TargetConfig): Record<string, string> {
  const preview = config.preview !== undefined;
  return {
    project: config.upstream,
    projectRules: config.projectRules,
    about: config.prompts.about,
    bugKind: config.prompts.bug,
    outOfScope: config.prompts.outOfScope,
    areas: config.prompts.areas,
    testApi: config.prompts.testApi,
    areaNote: preview ? PREVIEW_AREA_NOTE : "",
    previewChecks: preview ? PREVIEW_FIX_CHECKS : "",
  };
}

/** Reads a prompt template and fills it. Report fields (`title`, `body`, `url`) are fenced. */
export function buildPrompt(name: PromptName, values: Readonly<Record<string, string>>): string {
  const safe = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, ["title", "body", "url"].includes(key) ? fenceUntrusted(value) : value]),
  );
  return fill(readFileSync(promptPath(name), "utf8"), safe);
}
