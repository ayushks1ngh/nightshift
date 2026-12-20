import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";

describe("parseArgs", () => {
  it("accepts --target owner/repo", () => {
    expect(parseArgs(["--target", "octocat/hello-world"])).toEqual({
      ok: true,
      args: { target: "octocat/hello-world", owner: "octocat", repo: "hello-world" },
    });
  });

  it("accepts dots and underscores in the repository name", () => {
    const result = parseArgs(["--target", "my-org/repo_name.js"]);
    expect(result.ok).toBe(true);
  });

  it.each([
    [[], "missing --target owner/repo"],
    [["--target"], "--target needs a value like owner/repo"],
    [["--target", "--other"], "--target needs a value like owner/repo"],
    [["--verbose"], 'unknown argument "--verbose"'],
    [["octocat/hello-world"], 'unknown argument "octocat/hello-world"'],
    [["--target", "a/b", "--target", "c/d"], "--target was given more than once"],
    [["--target", "octocat"], 'target "octocat" must look like owner/repo'],
    [["--target", "a/b/c"], 'target "a/b/c" must look like owner/repo'],
    [["--target", "/repo"], 'target "/repo" has an invalid owner ""'],
    [["--target", "-bad/repo"], 'target "-bad/repo" has an invalid owner "-bad"'],
    [["--target", "bad--owner/repo"], 'target "bad--owner/repo" has an invalid owner "bad--owner"'],
    [["--target", "owner/"], 'target "owner/" has an invalid repository name ""'],
    [["--target", "owner/re po"], 'target "owner/re po" has an invalid repository name "re po"'],
    [["--target", "owner/.."], 'target "owner/.." has an invalid repository name ".."'],
    [["--target", "owner/."], 'target "owner/." has an invalid repository name "."'],
  ])("rejects %j", (argv, error) => {
    expect(parseArgs(argv)).toEqual({ ok: false, error });
  });
});
