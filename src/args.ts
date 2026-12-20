export interface NightArgs {
  target: string;
  owner: string;
  repo: string;
}

export type ParseResult = { ok: true; args: NightArgs } | { ok: false; error: string };

export const USAGE = "usage: npm run night -- --target <owner>/<repo>";

// GitHub owners: letters, digits and single hyphens, up to 39 characters, no leading hyphen.
const OWNER = /^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

const fail = (error: string): ParseResult => ({ ok: false, error });

/** Parses `--target owner/repo` from argv (without the node and script entries). */
export function parseArgs(argv: readonly string[]): ParseResult {
  let target: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg !== "--target") {
      return fail(`unknown argument "${arg}"`);
    }
    if (target !== undefined) {
      return fail("--target was given more than once");
    }
    target = argv[++i];
    if (target === undefined || target.startsWith("--")) {
      return fail("--target needs a value like owner/repo");
    }
  }
  if (target === undefined) {
    return fail("missing --target owner/repo");
  }
  return parseTarget(target);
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
