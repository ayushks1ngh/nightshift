import { timestamp, type Ledger } from "./db.js";

/** One lesson a night recorded, as the memory store answered (D59). */
export interface LearnedLesson {
  /** The night that recorded it. */
  nightId: string;
  bugId: string;
  role: string;
  kind: string;
  content: string;
  /** `stored` for a new lesson, `refreshed` for one the store already had. */
  outcome: "stored" | "refreshed";
  /** How often the lesson has been seen, this time included. */
  occurrences: number;
  expiresAt: string;
  /** The one rejection it came from, so a step that runs again never counts it twice. */
  observation: string;
}

/** One lesson that went into one prompt. */
export interface UsedLesson {
  nightId: string;
  bugId: string;
  /** The step the Tirion launch is recorded under, such as `fix-1`. */
  step: string;
  /** The prompt template, such as `fix-retry`. */
  prompt: string;
  role: string;
  content: string;
  occurrences: number;
}

export function hasLearned(ledger: Ledger, observation: string, role: string, content: string): boolean {
  return ledger.db.prepare("SELECT 1 FROM lessons_learned WHERE observation = ? AND role = ? AND content = ?").get(observation, role, content) !== undefined;
}

export function recordLearned(ledger: Ledger, lesson: LearnedLesson): void {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO lessons_learned (night_id, bug_id, role, kind, content, outcome, occurrences, expires_at, observation, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      lesson.nightId,
      lesson.bugId,
      lesson.role,
      lesson.kind,
      lesson.content,
      lesson.outcome,
      lesson.occurrences,
      lesson.expiresAt,
      lesson.observation,
      timestamp(ledger),
    );
}

/** The lessons a night recorded, in order. */
export function listLearned(ledger: Ledger, nightId: string): LearnedLesson[] {
  return ledger.db
    .prepare(
      `SELECT night_id AS nightId, bug_id AS bugId, role, kind, content, outcome, occurrences, expires_at AS expiresAt, observation
       FROM lessons_learned WHERE night_id = ? ORDER BY id`,
    )
    .all(nightId) as unknown as LearnedLesson[];
}

/** Keeps which lesson a prompt got; the same prompt sent again after a restart is kept once. */
export function recordUsed(ledger: Ledger, used: UsedLesson): void {
  ledger.db
    .prepare(
      `INSERT OR IGNORE INTO lessons_used (night_id, bug_id, step, prompt, role, content, occurrences, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(used.nightId, used.bugId, used.step, used.prompt, used.role, used.content, used.occurrences, timestamp(ledger));
}

/** The lessons a night's prompts got, in order. */
export function listUsed(ledger: Ledger, nightId: string): UsedLesson[] {
  return ledger.db
    .prepare(
      `SELECT night_id AS nightId, bug_id AS bugId, step, prompt, role, content, occurrences
       FROM lessons_used WHERE night_id = ? ORDER BY id`,
    )
    .all(nightId) as unknown as UsedLesson[];
}
