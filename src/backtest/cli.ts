import { isEntryPoint } from "../entry.js";
import { closeLedger, DEFAULT_LEDGER_PATH, getNight, openLedger } from "../ledger/index.js";
import { formatLine, type Writer } from "../log.js";
import { writeScorecard } from "./scorecard.js";

export const SCORECARD_USAGE = "usage: npm run scorecard -- --night <backtest night id>";

export interface ScorecardDeps {
  ledgerPath?: string;
  runsDir?: string;
  out?: Writer;
  err?: Writer;
}

/**
 * `npm run scorecard -- --night <id>`: rebuilds a backtest night's `scorecard.md` and `scorecard.json`
 * from the ledger, without running any bug again. Returns the exit code.
 */
export function scorecardMain(argv: readonly string[], deps: ScorecardDeps = {}): number {
  const out = deps.out ?? ((text: string) => process.stdout.write(text));
  const err = deps.err ?? ((text: string) => process.stderr.write(text));
  if (argv.length !== 2 || argv[0] !== "--night" || argv[1] === undefined || argv[1].startsWith("--")) {
    err(`${formatLine("error: expected exactly --night <backtest night id>")}\n${SCORECARD_USAGE}\n`);
    return 2;
  }
  const nightId = argv[1];
  const ledger = openLedger(deps.ledgerPath ?? DEFAULT_LEDGER_PATH);
  try {
    const night = getNight(ledger, nightId);
    if (night === undefined) {
      err(`${formatLine(`error: night ${nightId} is not in the ledger`)}\n`);
      return 2;
    }
    if (!night.target.startsWith("backtest:")) {
      err(`${formatLine(`error: night ${nightId} is not a backtest night; use npm run report -- --night ${nightId}`)}\n`);
      return 2;
    }
    const path = writeScorecard(ledger, nightId, deps.runsDir);
    out(`${formatLine(`scorecard written to ${path}`)}\n`);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exitCode = scorecardMain(process.argv.slice(2));
}
