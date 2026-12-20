/**
 * Text that GitHub turns into a visible cross-reference on the real upstream project. The crew must
 * never write any of it to GitHub: not in a title, body, comment, commit message or branch name.
 */
export const UPSTREAM_MENTIONS = ["psf/black#", "github.com/psf/black/issues/", "github.com/psf/black/pull/"] as const;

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
 * into plain words, so the check above passes for the right reason: `psf/black#12` becomes
 * `upstream issue 12`. It also breaks `@name` mentions, so nobody upstream gets pinged.
 */
export function scrubUpstreamMentions(text: string): string {
  return text
    .replace(/(?:https?:\/\/)?(?:www\.)?github\.com\/psf\/black\/(?:issues|pull)\/(\d*)/gi, "upstream issue $1")
    .replace(/psf\/black#(\d*)/gi, "upstream issue $1")
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b");
}

/** `5691` for bug `black-5691`: the upstream issue number, written as plain text, never as a link. */
export function upstreamIssueNumber(bugId: string): string {
  return bugId.slice(bugId.lastIndexOf("-") + 1);
}
