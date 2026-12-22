import { existsSync } from "node:fs";
import { closeLedger, openLedger } from "../ledger/index.js";
import { log, type LogOptions } from "../log.js";
import type { TargetConfig } from "../target/config.js";
import { backtestTarget, chooseCases, leftOutBy, NOTHING_SETTLED } from "./lane.js";
import { backtestBugId, type BacktestCase, type Mine } from "./miner.js";
import { settledCases, type Settled } from "./settled.js";

export interface MineOnlyOptions {
  config: TargetConfig;
  /** Finds up to `limit` past bugs; the miner in a real run. */
  mine: Mine;
  limit: number;
  /** Ignore earlier backtest nights, as `--fresh` does for a backtest night (D57). */
  fresh?: boolean;
  /** The ledger whose earlier backtest nights settled cases; only read, and only when it exists. */
  ledgerPath: string;
  log?: Omit<LogOptions, "bugId">;
}

/** `upstream PR 931, base 0123456789ab, merge 89abcdef0123; maintainers' tests: tests/test_x.py`. */
export function describeCase(kase: BacktestCase): string {
  return `upstream PR ${kase.pr}, base ${kase.baseSha.slice(0, 12)}, merge ${kase.mergeSha.slice(0, 12)}; maintainers' tests: ${kase.testFiles.join(", ")}`;
}

function earlierNights(options: MineOnlyOptions): Settled {
  if (options.fresh === true || !existsSync(options.ledgerPath)) {
    return NOTHING_SETTLED;
  }
  const ledger = openLedger(options.ledgerPath);
  try {
    return settledCases(ledger, backtestTarget(options.config.key));
  } finally {
    closeLedger(ledger);
  }
}

/**
 * `--backtest --mine-only`: mines past bugs exactly as a new backtest night would, prints each case a
 * night would queue with its base, and each case it would leave out with why, then returns. No
 * Tirion call, no clone, no environment, and nothing written to the ledger (D57).
 */
export async function mineOnly(options: MineOnlyOptions): Promise<BacktestCase[]> {
  const { config } = options;
  const say = (message: string, bugId?: string) => log(message, { ...options.log, ...(bugId === undefined ? {} : { bugId }) });
  const earlier = earlierNights(options);
  const mined = await options.mine(options.limit + earlier.settled.size + earlier.capped.size, leftOutBy(config, earlier));
  const { queue, leftOut } = chooseCases(config, mined, earlier, options.limit);
  for (const kase of queue) {
    say(`mine-only: case: ${describeCase(kase)}`, backtestBugId(config, kase.issue.number));
  }
  for (const out of leftOut) {
    say(`mine-only: left out (${out.why}): ${describeCase(out.kase)}`, backtestBugId(config, out.kase.issue.number));
  }
  say(`mine-only: ${queue.length} case(s) a backtest night of ${config.key} would queue; nothing queued, no Tirion call`);
  return queue;
}
