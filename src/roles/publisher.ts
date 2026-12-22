import { createPr, findOpenPr, type GitHub } from "../github/api.js";
import { assertNoUpstreamMention, scrubUpstreamMentions, upstreamIssueNumber } from "../github/mentions.js";
import { withRetry, type RetryOptions } from "../net/retry.js";
import { runEffectOnce, type Journal } from "../omega/effects.js";
import { exec as realExec, tail, type Exec } from "../target/exec.js";
import { git } from "../target/git.js";
import { noCulprit } from "./locator.js";

/** How long a push or "open PR" claim blocks a rerun; the existing-PR lookup prevents duplicates. */
export const EFFECT_LEASE_MS = 3 * 60_000;
const PUSH_MS = 5 * 60_000;

/** The `git -c` value that sends the token as an HTTP header: never in a remote URL or a file. */
export function authHeaderConfig(token: string): string {
  return `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
}

export interface PushInput {
  journal: Journal;
  /** `<night id>/<bug id>`. */
  taskId: string;
  /** 1 for the first fix, 2 and 3 for gate rounds: the step id is `push-<round>`. */
  round: number;
  worktree: string;
  branch: string;
  token: string;
  remote?: string;
  claimLeaseMs?: number;
  exec?: Exec;
  /** How a push that failed on the network is tried again; injected in tests. */
  retry?: RetryOptions;
}

/**
 * Pushes the bug's branch to the fork with `--force-with-lease`, once per round, through the journal.
 * Returns the commit pushed. The token goes to git only as an `http.extraheader` through `git -c`,
 * and never into an error message. A push that failed on the network is tried again inside the same
 * effect (pushing the same commit twice changes nothing); a rejected push is not.
 */
export async function pushBranch(input: PushInput): Promise<string> {
  const exec = input.exec ?? realExec;
  assertNoUpstreamMention(input.branch, "a branch name");
  const { result } = await runEffectOnce(input.journal, {
    taskId: input.taskId,
    stepId: `push-${input.round}`,
    claimLeaseMs: input.claimLeaseMs ?? EFFECT_LEASE_MS,
    handler: async () => {
      const sha = (await git(exec, input.worktree, ["rev-parse", "HEAD"])).trim();
      const args = [
        "-c",
        authHeaderConfig(input.token),
        "push",
        "--quiet",
        "--force-with-lease",
        // Upstream's tags live in the clone (D47); a `push.followTags` setting must never send them.
        "--no-follow-tags",
        input.remote ?? "origin",
        `${input.branch}:refs/heads/${input.branch}`,
      ];
      await withRetry(
        `git: pushing ${input.branch}`,
        async () => {
          const run = await exec("git", args, { cwd: input.worktree, timeoutMs: PUSH_MS });
          if (run.code !== 0 || run.timedOut) {
            const why = run.timedOut ? "timed out" : `failed with exit ${run.code}`;
            const output = tail(`${run.stderr}\n${run.stdout}`).split(input.token).join("***");
            throw new Error(`git push of ${input.branch} ${why}: ${output}`);
          }
        },
        input.retry,
      );
      return { sha };
    },
  });
  return (result as { sha: string }).sha;
}

export interface OpenPrInput {
  journal: Journal;
  taskId: string;
  github: GitHub;
  branch: string;
  base: string;
  title: string;
  body: string;
  claimLeaseMs?: number;
}

/**
 * Makes sure an open PR from `branch` into `base` exists on the fork. Looks one up first; only when
 * there is none does it open one, through the journal as `open-pr`, and the handler looks again
 * first, so a retry after a crash mid-call never opens a second PR. A transient failure is tried
 * again inside the same effect, looking again first, so it never opens a second PR either.
 */
export async function openPullRequest(input: OpenPrInput): Promise<{ number: number; created: boolean }> {
  const existing = await findOpenPr(input.github, input.branch);
  if (existing !== undefined) {
    return { number: existing.number, created: false };
  }
  const { result, replayed } = await runEffectOnce(input.journal, {
    taskId: input.taskId,
    stepId: "open-pr",
    claimLeaseMs: input.claimLeaseMs ?? EFFECT_LEASE_MS,
    handler: () =>
      withRetry(
        `GitHub: opening a PR for ${input.branch}`,
        async () => {
          const again = await findOpenPr(input.github, input.branch);
          const pr = again ?? (await createPr(input.github, { title: input.title, body: input.body, head: input.branch, base: input.base }));
          return { number: pr.number };
        },
        input.github.retry,
      ),
  });
  return { number: (result as { number: number }).number, created: !replayed };
}

export interface PrText {
  bugId: string;
  bugTitle: string;
  triageReason?: string;
  testPath: string;
  testId: string;
  culprit?: { sha: string; subject: string };
  /** Why there is no culprit, such as "not a regression: fails at 22.1.0" or "could not tell: ...". */
  locateReason?: string;
  fixSummary: string;
  /** Upstream issues whose banked tests fail without this fix and pass with it (D55); plain numbers, never links. */
  alsoFixes?: readonly number[];
  /** What the Skeptic's tests showed, as one line starting `Skeptic: ` (D56). */
  skeptic?: string;
  /** The file with the Skeptic's tests kept in the PR, when any were. */
  skepticPath?: string;
  /** Intents of Skeptic tests that fail with and without the fix. */
  openQuestions?: readonly string[];
}

// Inside a code span GitHub links nothing; a backtick would end the span early.
const code = (text: string) => `\`${text.replace(/`/g, "'")}\``;

// Plain text, one issue at a time: never `owner/repo#N` and never a link, so nothing upstream gets a cross-reference.
function alsoFixesLines(issues: readonly number[]): string[] {
  if (issues.length === 0) {
    return [];
  }
  const list = issues.map((n) => `upstream issue ${n}`).join(", ");
  return [`**Also fixes:** ${list}. Their banked reproduction tests fail without this fix and pass with it.`, ""];
}

function skepticLines(text: PrText): string[] {
  if (text.skeptic === undefined) {
    return [];
  }
  const kept = text.skepticPath === undefined ? "" : `. The extra proof fails without this fix and passes with it: ${code(text.skepticPath)}`;
  const questions = text.openQuestions ?? [];
  return [
    `**${text.skeptic.replace(/^Skeptic: /, "Skeptic:** ")}${kept}`,
    "",
    ...(questions.length === 0
      ? []
      : [
          "### Open questions for the reviewer",
          "",
          "The Skeptic's tests for these fail with and without this fix, so the fix does not cover them:",
          "",
          ...questions.map((q) => `- ${code(q)}`),
          "",
        ]),
  ];
}

/** The PR's title and body. Text from the report or a model is scrubbed of upstream mentions, then all of it is checked. */
export function prText(text: PrText): { title: string; body: string } {
  const title = `Hindsight: ${scrubUpstreamMentions(text.bugTitle)}`;
  const culprit =
    text.culprit === undefined
      ? noCulprit(text.locateReason === undefined ? undefined : scrubUpstreamMentions(text.locateReason))
      : `${code(text.culprit.sha.slice(0, 12))} ${code(text.culprit.subject)}`;
  const body = [
    `Prepared overnight by Hindsight for upstream issue ${upstreamIssueNumber(text.bugId)} (plain text, no link: we never write to the upstream project).`,
    "",
    `**Triage:** ${scrubUpstreamMentions(text.triageReason ?? "a bug")}`,
    "",
    `**Frozen reproduction test:** ${code(text.testPath)}, node ${code(text.testId)}. It failed at the base with the reported symptom, and it passes with this fix; its sha256 is unchanged since it was verified.`,
    "",
    `**Culprit:** ${culprit}`,
    "",
    `**Fix:** ${scrubUpstreamMentions(text.fixSummary)}`,
    "",
    ...alsoFixesLines(text.alsoFixes ?? []),
    ...skepticLines({
      ...text,
      ...(text.skeptic === undefined ? {} : { skeptic: scrubUpstreamMentions(text.skeptic) }),
      openQuestions: (text.openQuestions ?? []).map(scrubUpstreamMentions),
    }),
    "Checked by code before this PR was opened: the frozen test passes, the full suite has no new failures and no fewer passing tests, and only files under `src/` changed. A person reviews and merges; Hindsight never merges.",
  ].join("\n");
  assertNoUpstreamMention(title, "a PR title");
  assertNoUpstreamMention(body, "a PR body");
  return { title, body };
}
