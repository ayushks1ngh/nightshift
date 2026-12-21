import { knownUpstreams } from "../target/config.js";

/** The text GitHub turns into a cross-reference on `upstream` (`psf/black`), lower case. */
export const mentionsOf = (upstream: string): string[] => {
  const repo = upstream.toLowerCase();
  return [`${repo}#`, `github.com/${repo}/issues/`, `github.com/${repo}/pull/`];
};

/**
 * Text that GitHub turns into a visible cross-reference on a real upstream project: that of every
 * known target, so no target's text can point at another's upstream either. The crew must never
 * write any of it to GitHub: not in a title, body, comment, commit message or branch name.
 */
export const UPSTREAM_MENTIONS: readonly string[] = knownUpstreams().flatMap(mentionsOf);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const UPSTREAMS = knownUpstreams().map(escape).join("|");
const LINK = new RegExp(`(?:https?:\\/\\/)?(?:www\\.)?github\\.com\\/(?:${UPSTREAMS})\\/(?:issues|pull)\\/(\\d*)`, "gi");
const SHORT = new RegExp(`(?:${UPSTREAMS})#(\\d*)`, "gi");

/** Throws when `text` contains an upstream mention. Call it on everything before it is sent. */
export function assertNoUpstreamMention(text: string, what = "text"): void {
  const lower = text.toLowerCase();
  const found = UPSTREAM_MENTIONS.find((mention) => lower.includes(mention));
  if (found !== undefined) {
    throw new Error(`refusing to send ${what}: it mentions the upstream project ("${found}")`);
  }
}

/**
 * Rewrites upstream mentions in text we did not write ourselves (a report title, a model's summary)
 * into plain words, so the check above passes for the right reason: `psf/black#12` and
 * `pypa/packaging#12` become `upstream issue 12`. It also breaks `@name` mentions, so nobody upstream gets pinged.
 */
export function scrubUpstreamMentions(text: string): string {
  return text
    .replace(LINK, "upstream issue $1")
    .replace(SHORT, "upstream issue $1")
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b");
}

/** `5691` for bug `black-5691`: the upstream issue number, written as plain text, never as a link. */
export function upstreamIssueNumber(bugId: string): string {
  return bugId.slice(bugId.lastIndexOf("-") + 1);
}
