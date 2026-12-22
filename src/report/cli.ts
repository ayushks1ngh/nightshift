import { isEntryPoint } from "../entry.js";
import { closeLedger, DEFAULT_LEDGER_PATH, getNight, openLedger } from "../ledger/index.js";
import { formatLine, type Writer } from "../log.js";
import { htmlReportPath, writeMorningReport } from "./report.js";

export const REPORT_USAGE = "usage: npm run report -- --night <night id>";

export interface ReportDeps {
  ledgerPath?: string;
  runsDir?: string;
  out?: Writer;
  err?: Writer;
}

/** `npm run report -- --night <id>`: rebuilds the night's morning report from the ledger. Resolves to the exit code. */
export function reportMain(argv: readonly string[], deps: ReportDeps = {}): number {
  const out = deps.out ?? ((text: string) => process.stdout.write(text));
  const err = deps.err ?? ((text: string) => process.stderr.write(text));
  if (argv.length !== 2 || argv[0] !== "--night" || argv[1] === undefined || argv[1].startsWith("--")) {
    err(`${formatLine("error: expected exactly --night <night id>")}\n${REPORT_USAGE}\n`);
    return 2;
  }
  const nightId = argv[1];
  const ledger = openLedger(deps.ledgerPath ?? DEFAULT_LEDGER_PATH);
  try {
    if (getNight(ledger, nightId) === undefined) {
      err(`${formatLine(`error: night ${nightId} is not in the ledger`)}\n`);
      return 2;
    }
    const path = writeMorningReport(ledger, nightId, deps.runsDir);
    out(`${formatLine(`morning report written to ${path} and ${htmlReportPath(path)}`)}\n`);
    return 0;
  } finally {
    closeLedger(ledger);
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  process.exitCode = reportMain(process.argv.slice(2));
}
