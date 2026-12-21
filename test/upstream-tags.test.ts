import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openJournal } from "../src/omega/effects.js";
import { releaseTags } from "../src/roles/locator.js";
import { pushBranch } from "../src/roles/publisher.js";
import { getTarget } from "../src/target/config.js";
import { exec, type Exec, type ExecOptions } from "../src/target/exec.js";
import { baseCommit, commitFile, ensureClone, ensureWorktree } from "../src/target/git.js";
import { git, instantRetry, makeRepo, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const ID = ["-c", "user.name=t", "-c", "user.email=t@t"];
const isTagFetch = (args: readonly string[]) => args.includes("fetch") && args.includes("+refs/tags/*:refs/tags/*");

describe("upstream release tags", () => {
  let temp: ReturnType<typeof tempDir>;
  const url = (ownerRepo: string) => join(temp.dir, "remote", ownerRepo);
  const targets = () => join(temp.dir, "targets");
  const tags = (dir: string) => git(dir, "tag", "--list").split("\n").filter((tag) => tag !== "");

  beforeEach(() => {
    temp = tempDir("upstream-tags-");
    // Upstream has releases; the fork shares its history but, like a fork of the default branch only, no tags.
    const upstream = makeRepo(url("psf/black"));
    git(upstream, ...ID, "tag", "-a", "26.10.0", "-m", "26.10.0");
    git(upstream, "tag", "19.10b0");
    writeFileSync(join(upstream, "CHANGES.md"), "26.12.0\n");
    git(upstream, ...ID, "add", ".");
    git(upstream, ...ID, "commit", "--quiet", "-m", "release");
    git(upstream, ...ID, "tag", "-a", "26.12.0", "-m", "26.12.0");
    git(temp.dir, "clone", "--quiet", "--single-branch", "--no-tags", upstream, url("ayushks1ngh/black"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    temp.remove();
  });

  it("fetches upstream's tags into the clone only, so the Locator has releases to compare with", async () => {
    expect(tags(url("ayushks1ngh/black"))).toEqual([]);
    const clone = await ensureClone(BLACK, targets(), { url });
    expect(tags(clone.dir)).toEqual(["19.10b0", "26.10.0", "26.12.0"]);
    const base = await baseCommit(clone);
    expect(releaseTags(git(clone.dir, "tag", "--list", "--merged", base).split("\n"))).toEqual(["26.12.0", "26.10.0"]);
    // Refreshing is safe, and the fork never gets a tag.
    await ensureClone(BLACK, targets(), { url });
    expect(tags(clone.dir)).toEqual(["19.10b0", "26.10.0", "26.12.0"]);
    expect(tags(url("ayushks1ngh/black"))).toEqual([]);
  });

  it("never pushes the tags to the fork, even with push.followTags set", async () => {
    const clone = await ensureClone(BLACK, targets(), { url });
    git(clone.dir, "config", "push.followTags", "true");
    const worktree = await ensureWorktree(clone, "n1", "black-1", await baseCommit(clone), { root: join(temp.dir, "worktrees") });
    writeFileSync(join(worktree, "fix.txt"), "fix\n");
    const sha = await commitFile(worktree, "fix.txt", "Fix it");
    const branch = "hindsight/n1/black-1";
    const journal = await openJournal(join(temp.dir, "journal.sqlite"));
    try {
      expect(await pushBranch({ journal, taskId: "n1/black-1", round: 1, worktree, branch, token: "unused" })).toBe(sha);
    } finally {
      journal.close();
    }
    expect(git(url("ayushks1ngh/black"), "rev-parse", branch)).toBe(sha);
    expect(tags(url("ayushks1ngh/black"))).toEqual([]);
  });

  it("fetches the tags with no credentials: no secret, no global config, no credential helper", async () => {
    vi.stubEnv("GITHUB_TOKEN", "ghp_secret123");
    const seen: { args: readonly string[]; env?: NodeJS.ProcessEnv }[] = [];
    const recording: Exec = (command, args, options: ExecOptions) => {
      if (isTagFetch(args)) {
        seen.push({ args, env: options.env });
      }
      return exec(command, args, options);
    };
    await ensureClone(BLACK, targets(), { url, exec: recording });
    expect(seen).toHaveLength(1);
    const [fetch] = seen;
    expect(fetch?.args).toEqual(["-c", "credential.helper=", "-c", "http.extraHeader=", "fetch", "--quiet", "--no-recurse-submodules", "--no-tags", url("psf/black"), "+refs/tags/*:refs/tags/*"]);
    expect(fetch?.env?.GITHUB_TOKEN).toBeUndefined();
    expect(Object.values(fetch?.env ?? {})).not.toContain("ghp_secret123");
    expect(fetch?.env).toMatchObject({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  });

  it("retries a failed tag fetch, then logs it and goes on without tags", async () => {
    const failing: Exec = async (command, args, options) =>
      isTagFetch(args) ? { code: 128, stdout: "", stderr: "fatal: unable to access: Could not resolve host: github.com", timedOut: false } : exec(command, args, options);
    const retry = { ...instantRetry(), tries: 2 };
    const logged: string[] = [];
    const clone = await ensureClone(BLACK, targets(), { url, exec: failing, retry, log: (line) => logged.push(line) });
    expect(retry.lines).toHaveLength(1);
    expect(retry.lines[0]).toContain("git: fetching tags from psf/black: try 1 of 2 failed");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^git: could not fetch release tags from psf\/black, going on without them: .*Could not resolve host/);
    expect(tags(clone.dir)).toEqual([]);
    expect(git(clone.dir, "rev-parse", "upstream/main")).toMatch(/^[0-9a-f]{40}$/);
  });
});
