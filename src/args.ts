export interface NightArgs {
  target: string;
  owner: string;
  repo: string;
  /** Run this many fake bugs instead of real ones. */
  demo?: number;
}

export type ParseResult = { ok: true; args: NightArgs } | { ok: false; error: string };

export const USAGE = "usage: npm run night -- --target <owner>/<repo> [--demo <n>]";

export const MAX_DEMO_BUGS = 100;

// GitHub owners: letters, digits and single hyphens, up to 39 characters, no leading hyphen.
const OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

const fail = (error: string): ParseResult => ({ ok: false, error });

const FLAGS: Readonly<Record<string, string>> = {
  "--target": "a value like owner/repo",
  "--demo": "a number of bugs",
};

/** Parses `--target owner/repo [--demo <n>]` from argv (without the node and script entries). */
export function parseArgs(argv: readonly string[]): ParseResult {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const needs = FLAGS[arg];
    if (needs === undefined) {
      return fail(`unknown argument "${arg}"`);
    }
    if (values.has(arg)) {
      return fail(`${arg} was given more than once`);
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) {
      return fail(`${arg} needs ${needs}`);
    }
    values.set(arg, value);
  }
  const target = values.get("--target");
  if (target === undefined) {
    return fail("missing --target owner/repo");
  }
  const parsed = parseTarget(target);
  const demo = values.get("--demo");
  if (!parsed.ok || demo === undefined) {
    return parsed;
  }
  if (!/^\d+$/.test(demo) || Number(demo) < 1 || Number(demo) > MAX_DEMO_BUGS) {
    return fail(`--demo "${demo}" must be a whole number from 1 to ${MAX_DEMO_BUGS}`);
  }
  return { ok: true, args: { ...parsed.args, demo: Number(demo) } };
}

function parseTarget(target: string): ParseResult {
  const parts = target.split("/");
  if (parts.length !== 2) {
    return fail(`target "${target}" must look like owner/repo`);
  }
  const [owner, repo] = parts as [string, string];
  if (!OWNER.test(owner)) {
    return fail(`target "${target}" has an invalid owner "${owner}"`);
  }
  if (!REPO.test(repo) || repo === "." || repo === "..") {
    return fail(`target "${target}" has an invalid repository name "${repo}"`);
  }
  return { ok: true, args: { target, owner, repo } };
}
