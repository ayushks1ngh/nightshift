export type Clock = () => Date;
export type Writer = (text: string) => void;

export interface LogOptions {
  bugId?: string;
  now?: Clock;
  write?: Writer;
}

const NIGHT = "night";

const systemClock: Clock = () => new Date();
const stdout: Writer = (text) => {
  process.stdout.write(text);
};

/** Formats `<ISO timestamp> [<bug id or "night">] <message>`. */
export function formatLine(message: string, bugId?: string, now: Clock = systemClock): string {
  const scope = bugId === undefined || bugId === "" ? NIGHT : bugId;
  return `${now().toISOString()} [${scope}] ${message}`;
}

/** Writes one formatted log line, ending in a newline, to stdout by default. */
export function log(message: string, options: LogOptions = {}): void {
  const write = options.write ?? stdout;
  write(`${formatLine(message, options.bugId, options.now)}\n`);
}
