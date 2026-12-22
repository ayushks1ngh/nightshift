/** HTML that is safe to put on the page. Only the `html` tag makes it, so text can never pass as markup. */
class Html {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  toString(): string {
    return this.#text;
  }
}

export type { Html };

/** What a template may hold: safe HTML as it is, text and numbers escaped, nothing for undefined. */
export type HtmlValue = Html | string | number | undefined | readonly HtmlValue[];

const ENTITIES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

// Control characters, and the marks that reorder text on screen and could disguise a title.
const HIDDEN = /[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu;

/** Text made safe for element content and for quoted attributes. */
export function escapeHtml(text: string): string {
  return text.replace(HIDDEN, "\ufffd").replace(/[&<>"'`]/g, (ch) => ENTITIES[ch] as string);
}

function render(value: HtmlValue): string {
  if (value === undefined) {
    return "";
  }
  if (value instanceof Html) {
    return value.toString();
  }
  return Array.isArray(value) ? value.map(render).join("") : escapeHtml(String(value));
}

/** Builds HTML from a template; every value that is not already safe HTML is escaped. */
export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): Html {
  return new Html(strings.reduce((out, part, i) => out + render(values[i - 1]) + part));
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The fork behind a night's target; a backtest night's target names it after `backtest:`. */
const forkOf = (target: string) => target.replace(/^backtest:/, "");

function forkLink(target: string, path: string, text: HtmlValue): Html {
  const fork = forkOf(target);
  return REPO.test(fork) ? html`<a href="https://github.com/${fork}/${path}">${text}</a>` : html`${text}`;
}

/** A link to a pull request on the fork. */
export const prLink = (target: string, pr: number): Html => forkLink(target, `pull/${Math.trunc(pr)}`, `PR #${pr}`);

/** A commit's short sha, linked to the fork when it is a full sha. */
export function commitLink(target: string, sha: string): Html {
  const short = html`<code>${sha.slice(0, 12)}</code>`;
  return /^[0-9a-f]{40}$/.test(sha) ? forkLink(target, `commit/${sha}`, short) : short;
}
