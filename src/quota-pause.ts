import { endQuotaPause, openQuotaPause, recordQuotaPause, type Ledger, type QuotaPause } from "./ledger/index.js";
import { localTime, type Clock } from "./log.js";
import type { RunLog } from "./run-log.js";
import type { QuotaExhaustedError } from "./tirion/quota.js";

/** After a quota pause, model work starts again this long after the quota's reset time. */
export const QUOTA_MARGIN_MS = 2 * 60_000;

export interface QuotaPauserOptions {
  ledger: Ledger;
  nightId: string;
  log: RunLog;
  clock: Clock;
  sleep: (ms: number) => Promise<void>;
  /** The longest single sleep, so the clock is looked at again after the machine was suspended. */
  pollMs: number;
  /** What pauses, for the log. */
  what: "night" | "backtest";
  /** The stop time (epoch ms): no model work starts at or after it. */
  cutoff?: number;
  /** Work without a model to do after each sleep. Without it, nothing is worth waiting for past the stop time. */
  onPoll?: () => Promise<void>;
  /** Called when a pause is over, with the bug to resume first. */
  onOver: (bugId: string | undefined) => void;
}

export interface QuotaPauser {
  /** The pause going on now. */
  current: () => QuotaPause | undefined;
  /** Records a pause and waits it out. Returns false when the quota comes back after the stop time. */
  pauseFor: (error: QuotaExhaustedError, bugId: string | undefined) => Promise<boolean>;
  /** Goes on with the pause a killed process left open, if any. Returns false when the run must end instead. */
  resumeOpen: () => Promise<boolean>;
}

/** The model-quota pause of a live night and of a backtest run on its own (D40, D62). Kept in the ledger. */
export function quotaPauser(options: QuotaPauserOptions): QuotaPauser {
  const { ledger, nightId, log, clock, cutoff, what } = options;
  let paused: QuotaPause | undefined;

  const waitOut = async (pause: QuotaPause) => {
    paused = pause;
    const resumeAt = Date.parse(pause.resumeAt);
    const until = Math.min(resumeAt, cutoff ?? resumeAt);
    while (clock().getTime() < until) {
      await options.sleep(Math.min(options.pollMs, until - clock().getTime()));
      await options.onPoll?.();
    }
    paused = undefined;
    endQuotaPause(ledger, pause.id);
    options.onOver(pause.bugId);
    log(`model quota pause over${pause.bugId === undefined ? "" : `; resuming bug ${pause.bugId}`}`);
  };

  const logEnd = (resetsAt: Date, bugId: string | undefined) =>
    log(
      `model quota exhausted; it resets at ${localTime(resetsAt)}, after the ${what}'s stop time ` +
        `${localTime(new Date(cutoff as number))}: ending the ${what}`,
      bugId,
    );

  return {
    current: () => paused,
    pauseFor: async (error, bugId) => {
      const resumeAt = new Date(error.resetsAt.getTime() + QUOTA_MARGIN_MS);
      const endsNight = cutoff !== undefined && resumeAt.getTime() >= cutoff;
      const pause = recordQuotaPause(ledger, nightId, {
        ...(bugId === undefined ? {} : { bugId }),
        resetsAt: error.resetsAt.toISOString(),
        resumeAt: resumeAt.toISOString(),
        endsNight,
      });
      if (endsNight) {
        logEnd(error.resetsAt, bugId);
        return false;
      }
      log(`model quota exhausted; pausing until ${localTime(resumeAt)}`, bugId);
      await waitOut(pause);
      return true;
    },
    resumeOpen: async () => {
      const open = openQuotaPause(ledger, nightId);
      if (open === undefined) {
        return true;
      }
      const resumeAt = Date.parse(open.resumeAt);
      if (options.onPoll === undefined && cutoff !== undefined && resumeAt >= cutoff && clock().getTime() < resumeAt) {
        endQuotaPause(ledger, open.id);
        logEnd(new Date(open.resetsAt), open.bugId);
        return false;
      }
      log(`resuming a model quota pause; waiting until ${localTime(new Date(open.resumeAt))}`, open.bugId);
      await waitOut(open);
      return true;
    },
  };
}
