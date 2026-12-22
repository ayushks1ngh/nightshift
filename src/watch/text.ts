/** Text for a terminal: ledger and log text may hold a stranger's or a model's words. */

/** One line with no control or invisible formatting character, so no text can send the terminal a command. */
export const clean = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;

/** How many terminal columns a character takes. */
function charWidth(char: string): number {
  if (/\p{M}/u.test(char)) {
    return 0;
  }
  return WIDE.test(char) ? 2 : 1;
}

export const widthOf = (text: string) => [...text].reduce((sum, char) => sum + charWidth(char), 0);

/** `text` in at most `width` columns, ending in `…` when it was cut. */
export function fit(text: string, width: number): string {
  if (widthOf(text) <= width) {
    return text;
  }
  let out = "";
  let used = 0;
  for (const char of text) {
    used += charWidth(char);
    if (used > width - 1) {
      break;
    }
    out += char;
  }
  return `${out.trimEnd()}…`;
}

/** Joins `parts` with ` · ` into lines of at most `width` columns, never cutting inside a part that fits. */
export function wrapParts(parts: readonly string[], width: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const last = lines.at(-1);
    const joined = last === undefined ? part : `${last} · ${part}`;
    if (last !== undefined && widthOf(joined) <= width) {
      lines[lines.length - 1] = joined;
    } else {
      lines.push(part);
    }
  }
  return lines;
}
