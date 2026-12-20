import { inTransaction, timestamp, type Ledger } from "./db.js";

/** A `quota_pause` event: the night stopped starting model work until the quota came back. */
export interface QuotaPause {
  id: number;
  nightId: string;
  /** The bug whose step hit the quota; it is resumed first once the pause is over. */
  bugId?: string;
  /** When the quota comes back (ISO). */
  resetsAt: string;
  /** When the night resumes: the reset time plus a margin (ISO). */
  resumeAt: string;
  /** When the pause began (ISO). */
  at: string;
  /** When the pause ended (ISO); unset while it lasts, or when the process died during it. */
  endedAt?: string;
  /** True when the reset was after the night's stop time, so the night ended instead of waiting. */
  endsNight: boolean;
}

export interface QuotaPauseInput {
  bugId?: string;
  resetsAt: string;
  resumeAt: string;
  endsNight?: boolean;
}

interface Row {
  id: number;
  night_id: string;
  bug_id: string | null;
  resets_at: string;
  resume_at: string;
  at: string;
  ended_at: string | null;
  ends_night: number;
}

const toPause = (row: Row): QuotaPause => ({
  id: row.id,
  nightId: row.night_id,
  ...(row.bug_id === null ? {} : { bugId: row.bug_id }),
  resetsAt: row.resets_at,
  resumeAt: row.resume_at,
  at: row.at,
  ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
  endsNight: row.ends_night === 1,
});

/** Records the start of a quota pause and returns it. A pause that ends the night is ended at once. */
export function recordQuotaPause(ledger: Ledger, nightId: string, input: QuotaPauseInput): QuotaPause {
  return inTransaction(ledger, () => {
    const at = timestamp(ledger);
    const endsNight = input.endsNight === true;
    const { lastInsertRowid } = ledger.db
      .prepare(
        "INSERT INTO quota_pauses (night_id, bug_id, resets_at, resume_at, at, ended_at, ends_night) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(nightId, input.bugId ?? null, input.resetsAt, input.resumeAt, at, endsNight ? at : null, endsNight ? 1 : 0);
    return getQuotaPause(ledger, Number(lastInsertRowid)) as QuotaPause;
  });
}

function getQuotaPause(ledger: Ledger, id: number): QuotaPause | undefined {
  const row = ledger.db.prepare("SELECT * FROM quota_pauses WHERE id = ?").get(id);
  return row === undefined ? undefined : toPause(row as unknown as Row);
}

/** Marks a pause over, now. A pause already over keeps its end. */
export function endQuotaPause(ledger: Ledger, id: number): void {
  ledger.db.prepare("UPDATE quota_pauses SET ended_at = ? WHERE id = ? AND ended_at IS NULL").run(timestamp(ledger), id);
}

/** The night's quota pauses, oldest first. */
export function listQuotaPauses(ledger: Ledger, nightId: string): QuotaPause[] {
  const rows = ledger.db.prepare("SELECT * FROM quota_pauses WHERE night_id = ? ORDER BY id").all(nightId);
  return (rows as unknown as Row[]).map(toPause);
}

/** The pause still going on, if a process died during one. */
export function openQuotaPause(ledger: Ledger, nightId: string): QuotaPause | undefined {
  return listQuotaPauses(ledger, nightId).find((pause) => pause.endedAt === undefined);
}

/** How long the pauses lasted; a pause with no end counts up to its resume time. */
export function pausedMs(pauses: readonly QuotaPause[]): number {
  return pauses.reduce((sum, pause) => sum + Math.max(0, Date.parse(pause.endedAt ?? pause.resumeAt) - Date.parse(pause.at)), 0);
}
