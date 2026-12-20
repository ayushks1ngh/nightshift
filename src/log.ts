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

/** `2026-12-21 02:02 UTC+05:30`: a time on this machine's clock, with its offset so it cannot be misread. */
export function localTime(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${day} ${two(date.getHours())}:${two(date.getMinutes())} UTC${sign}${two(Math.floor(abs / 60))}:${two(abs % 60)}`;
}

/** Writes one formatted log line, ending in a newline, to stdout by default. */
export function log(message: string, options: LogOptions = {}): void {
  const write = options.write ?? stdout;
  write(`${formatLine(message, options.bugId, options.now)}\n`);
}
