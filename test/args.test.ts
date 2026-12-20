import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";

describe("parseArgs", () => {
  it("accepts --target owner/repo", () => {
    expect(parseArgs(["--target", "octocat/hello-world"])).toEqual({
      ok: true,
      args: { target: "octocat/hello-world", owner: "octocat", repo: "hello-world" },
    });
  });

  it("accepts --demo <n> in either order", () => {
    const args = { target: "octocat/hello-world", owner: "octocat", repo: "hello-world", demo: 3 };
    expect(parseArgs(["--target", "octocat/hello-world", "--demo", "3"])).toEqual({ ok: true, args });
    expect(parseArgs(["--demo", "3", "--target", "octocat/hello-world"])).toEqual({ ok: true, args });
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
    [["--demo", "3"], "missing --target owner/repo"],
    [["--target", "a/b", "--demo"], "--demo needs a number of bugs"],
    [["--target", "a/b", "--demo", "1", "--demo", "2"], "--demo was given more than once"],
    [["--target", "a/b", "--demo", "0"], '--demo "0" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "101"], '--demo "101" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "2.5"], '--demo "2.5" must be a whole number from 1 to 100'],
    [["--target", "a/b", "--demo", "-1"], '--demo "-1" must be a whole number from 1 to 100'],
    [["--target", "nope", "--demo", "1"], 'target "nope" must look like owner/repo'],
  ])("rejects %j", (argv, error) => {
    expect(parseArgs(argv)).toEqual({ ok: false, error });
  });
});
