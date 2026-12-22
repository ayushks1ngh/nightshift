import { listLearned, listUsed, type Ledger, type UsedLesson } from "../ledger/index.js";

/** One lesson the night recorded, once per role however often it came up. */
export interface LessonLine {
  content: string;
  role: string;
  /** New tonight, rather than known from before and refreshed. */
  isNew: boolean;
  /** How often it had been seen when the night last recorded it. */
  seen: number;
  bugs: string[];
}

/** One prompt that got lessons. */
export interface PromptLessons {
  bugId: string;
  step: string;
  prompt: string;
  lessons: UsedLesson[];
}

/** What the night learned, the new lessons first. */
export function learnedTonight(ledger: Ledger, nightId: string): LessonLine[] {
  const lines = new Map<string, LessonLine>();
  for (const row of listLearned(ledger, nightId)) {
    const key = `${row.role} ${row.content}`;
    const line = lines.get(key) ?? { content: row.content, role: row.role, isNew: false, seen: 0, bugs: [] };
    line.isNew ||= row.outcome === "stored";
    line.seen = Math.max(line.seen, row.occurrences);
    if (!line.bugs.includes(row.bugId)) {
      line.bugs.push(row.bugId);
    }
    lines.set(key, line);
  }
  const all = [...lines.values()];
  return [...all.filter((line) => line.isNew), ...all.filter((line) => !line.isNew)];
}

/** Which prompts got which lessons, in the order they were sent. */
export function usedTonight(ledger: Ledger, nightId: string): PromptLessons[] {
  const prompts = new Map<string, PromptLessons>();
  for (const row of listUsed(ledger, nightId)) {
    const key = `${row.bugId} ${row.step} ${row.prompt}`;
    const prompt = prompts.get(key) ?? { bugId: row.bugId, step: row.step, prompt: row.prompt, lessons: [] };
    prompt.lessons.push(row);
    prompts.set(key, prompt);
  }
  return [...prompts.values()];
}

export const NOTHING_LEARNED = "No lesson was recorded this night.";
export const NOTHING_USED = "No prompt got a lesson this night.";
export const LEARNED_NOTE = "Each comes from work that code rejected, in words from a fixed template. A lesson expires 14 days after it was last seen.";
