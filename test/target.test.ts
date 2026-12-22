import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { byCodeUnit } from "../src/order.js";
import { backtestOnlyMessage, getTarget, isLive, knownTargets, repoName, type TargetConfig } from "../src/target/config.js";
import { ENV_MARKER, envDir, ensureEnv, ensureEnvAt, installCommands } from "../src/target/env.js";
import { exec, execOk, onPath, tail, withoutSecrets, type Exec } from "../src/target/exec.js";
import { baseCommit, bugBranch, changedFiles, commitFile, ensureClone, ensureWorktree, gitEnv, type Clone } from "../src/target/git.js";
import { hsExpectFailScript, hsTestScript, PYTEST_ARGS, writeHsTest } from "../src/target/hs-test.js";
import { runTests, type TestRun } from "../src/target/run-tests.js";
import { writeFakePytest } from "./fixtures/fake-pytest.js";
import { git as run, instantRetry, makeRepo, tempDir } from "./helpers.js";

const BLACK = getTarget("ayushks1ngh/black");
const PACKAGING = getTarget("ayushks1ngh/packaging");

describe("target config", () => {
  it("knows the black fork", () => {
    expect(knownTargets()).toEqual(["ayushks1ngh/black", "ayushks1ngh/packaging"]);
    expect(isLive(BLACK)).toBe(true);
    expect(BLACK).toMatchObject({ importName: "black", cacheEnv: ["BLACK_CACHE_DIR", "XDG_CACHE_HOME"] });
    expect(BLACK).toMatchObject({
      upstream: "psf/black",
      fork: "ayushks1ngh/black",
      defaultBranch: "main",
      bugLabels: ["T: bug"],
      sonarProjectKey: "ayushks1ngh_black",
      python: "python3.12",
      sourceDir: "src",
      testDir: "tests",
      reproDir: "tests/hindsight",
    });
  });

  it("states black's stability policy and how to tell its preview tests", () => {
    expect(BLACK.projectRules).toContain("stable style changes only once a year");
    expect(BLACK.projectRules).toContain("`Preview` feature in `src/black/mode.py`");
    expect(BLACK.projectRules).toContain("a crash, output that is not valid Python or whose AST differs");
    expect(BLACK.projectRules).toContain("is `not_bug`, unless it is one of the exceptions");
    expect(BLACK.projectRules).toContain("A regression is an exception too: stable output that changed by accident in a recent release");
    expect(BLACK.projectRules).toContain("It is fixed in the stable style by restoring the earlier stable output.");
    expect(BLACK.projectRules).toContain("a regression is a `bug` with the `area` `regression`");
    expect(BLACK.projectRules).toContain("For a `regression`, format without preview and assert the earlier stable output.");
    const preview = BLACK.preview as NonNullable<TargetConfig["preview"]>;
    for (const text of ["# flags: --preview\n", "black.Mode(preview=True)", "Mode(enabled_features={Preview.hug_parens})", "# flags: --unstable"]) {
      expect(preview.testText.test(text)).toBe(true);
    }
    expect(preview.testText.test("black.format_str(src, mode=black.Mode())")).toBe(false);
    expect(preview.testId.test("tests.test_format::test_simple_format[preview_long_strings]")).toBe(true);
    expect(preview.testId.test("tests.test_format::test_simple_format[comments]")).toBe(false);
  });

  it("knows the packaging fork, for backtests only, with none of black's formatter checks", () => {
    expect(PACKAGING).toMatchObject({
      key: "ayushks1ngh/packaging",
      upstream: "pypa/packaging",
      fork: "ayushks1ngh/packaging",
      defaultBranch: "main",
      bugLabels: ["bug"],
      sonarProjectKey: "ayushks1ngh_packaging",
      live: false,
      python: "python3.12",
      install: { extras: "", groups: ["test"], packages: ["pytest-cov"] },
      sourceDir: "src",
      testDir: "tests",
      reproDir: "tests/hindsight",
      importName: "packaging",
      knownFixes: [{ issue: 928, pr: 931 }],
    });
    expect(isLive(PACKAGING)).toBe(false);
    expect(PACKAGING.preview).toBeUndefined();
    expect(PACKAGING.cacheEnv).toBeUndefined();
    expect(backtestOnlyMessage(PACKAGING)).toBe(
      "ayushks1ngh/packaging is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)",
    );
    for (const rule of ["PEP 440", "PEP 508", "pylock.toml", "SPDX", "mypy runs in strict mode", "`-p no:tmpdir`", "`not_bug`", "`out_of_scope`"]) {
      expect(PACKAGING.projectRules).toContain(rule);
    }
    expect(PACKAGING.projectRules).toContain("quotes, in a comment, the rule of the specification");
    const words = [PACKAGING.projectRules, ...Object.values(PACKAGING.prompts)].join("\n");
    expect(words).not.toMatch(/black|formatter|preview|stable style/i);
  });

  it("refuses an unknown target clearly", () => {
    expect(() => getTarget("octocat/hello-world")).toThrow(
      'unknown target "octocat/hello-world"; known targets: ayushks1ngh/black, ayushks1ngh/packaging',
    );
  });

  it("names the repository", () => {
    expect(repoName("psf/black")).toBe("black");
    expect(repoName("black")).toBe("black");
  });
});

describe("withoutSecrets", () => {
  it("drops tokens, keys and passwords from the target's environment", () => {
    expect(
      withoutSecrets({ PATH: "/bin", HOME: "/h", GITHUB_TOKEN: "g", SONAR_TOKEN: "s", OPENAI_API_KEY: "k", DB_PASSWORD: "p", KEYBOARD: "us" }),
    ).toEqual({ PATH: "/bin", HOME: "/h", KEYBOARD: "us" });
  });

  it("gives git no secrets, no inherited GIT_* variables and no system config", () => {
    expect(gitEnv({ PATH: "/bin", GIT_DIR: "/elsewhere/.git", GIT_INDEX_FILE: "i", GITHUB_TOKEN: "g", GITHUB_ACTIONS: "true" })).toEqual({
      PATH: "/bin",
      GITHUB_ACTIONS: "true",
      GIT_CONFIG_NOSYSTEM: "1",
    });
  });
});

describe("exec helpers", () => {
  it("returns output and exit codes, and never throws for a failing program", async () => {
    expect(await exec("sh", ["-c", "echo out; echo err >&2; exit 3"], { timeoutMs: 5000 })).toEqual({
      code: 3,
      stdout: "out\n",
      stderr: "err\n",
      timedOut: false,
    });
    const missing = await exec("/no/such/program", [], { timeoutMs: 5000 });
    expect(missing.code).toBe(-1);
  });

  it("execOk throws with the end of stderr, or the time limit", async () => {
    await expect(execOk(exec, "sh", ["-c", "echo bad >&2; exit 1"], { timeoutMs: 5000 })).rejects.toThrow(
      '"sh -c echo bad >&2; exit 1" failed with exit 1: bad',
    );
    await expect(execOk(exec, "sleep", ["5"], { timeoutMs: 200 })).rejects.toThrow('"sleep 5" timed out after 0 s');
  });

  it("tail keeps the last lines", () => {
    expect(tail("a\nb\nc\n", 2)).toBe("b\nc");
  });

  it("finds programs on PATH", () => {
    expect(onPath("sh")).toBe(true);
    expect(onPath("no-such-program-hindsight", "/bin::/usr/bin")).toBe(false);
  });
});

describe("clone, worktrees and commits", () => {
  let temp: ReturnType<typeof tempDir>;
  let clone: Clone;
  let base: string;
  const url = (ownerRepo: string) => join(temp.dir, "remote", ownerRepo);

  beforeEach(async () => {
    temp = tempDir("target-");
    makeRepo(url("ayushks1ngh/black"));
    makeRepo(url("psf/black"));
    clone = await ensureClone(BLACK, join(temp.dir, "targets"), { url });
    base = await baseCommit(clone);
  });

  afterEach(() => temp.remove());

  it("clones the fork with an upstream remote, and is idempotent", async () => {
    expect(clone.dir).toBe(join(temp.dir, "targets", "black"));
    expect(run(clone.dir, "remote").split("\n").sort(byCodeUnit)).toEqual(["origin", "upstream"]);
    expect(run(clone.dir, "rev-parse", "upstream/main")).toMatch(/^[0-9a-f]{40}$/);
    expect(base).toBe(run(url("ayushks1ngh/black"), "rev-parse", "HEAD"));
    expect(existsSync(`${clone.dir}.partial`)).toBe(false);
    const again = await ensureClone(BLACK, join(temp.dir, "targets"), { url });
    expect(again.dir).toBe(clone.dir);
  });

  it("tries a clone and a fetch again after a network failure", async () => {
    const failed: string[] = [];
    const flaky: Exec = async (command, args, options) => {
      const verb = args.find((arg) => arg === "clone" || arg === "fetch");
      if (verb !== undefined && !failed.includes(verb)) {
        failed.push(verb);
        return { code: 128, stdout: "", stderr: "fatal: unable to access: Could not resolve host: github.com", timedOut: false };
      }
      return exec(command, args, options);
    };
    const retry = instantRetry();
    const fresh = await ensureClone(BLACK, join(temp.dir, "other-targets"), { url, exec: flaky, retry });
    expect(run(fresh.dir, "rev-parse", "upstream/main")).toMatch(/^[0-9a-f]{40}$/);
    expect(failed).toEqual(["clone", "fetch"]);
    expect(retry.lines.map((line) => line.split(":")[1])).toEqual([" cloning ayushks1ngh/black", " fetching ayushks1ngh/black"]);
  });

  it("names the bug branch after the night and the bug", () => {
    expect(bugBranch("2026-12-20-ayushks1ngh-black", "black-5691")).toBe("hindsight/2026-12-20-ayushks1ngh-black/black-5691");
  });

  it("makes a worktree on hindsight/<night>/<bug> at the base, and reuses it", async () => {
    const root = join(temp.dir, "worktrees");
    const path = await ensureWorktree(clone, "night-1", "black-1", base, { root });
    expect(path).toBe(join(root, "night-1", "black-1"));
    expect(run(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("hindsight/night-1/black-1");
    expect(run(path, "rev-parse", "HEAD")).toBe(base);
    writeFileSync(join(path, "keep.txt"), "x");
    expect(await ensureWorktree(clone, "night-1", "black-1", base, { root })).toBe(path);
    expect(existsSync(join(path, "keep.txt"))).toBe(true);
  });

  it("re-adds a worktree deleted by hand on its existing branch", async () => {
    const root = join(temp.dir, "worktrees");
    const path = await ensureWorktree(clone, "night-1", "black-2", base, { root });
    writeFileSync(join(path, "t.py"), "x");
    await commitFile(path, "t.py", "add t");
    rmSync(path, { recursive: true, force: true });
    const again = await ensureWorktree(clone, "night-1", "black-2", base, { root });
    expect(existsSync(join(again, "t.py"))).toBe(true);
    expect(run(again, "rev-parse", "--abbrev-ref", "HEAD")).toBe(bugBranch("night-1", "black-2"));
  });

  it("gives two nights that queue the same bug a worktree each, on their own branches", async () => {
    const root = join(temp.dir, "worktrees");
    const first = await ensureWorktree(clone, "2026-12-20-a", "black-5691", base, { root });
    writeFileSync(join(first, "first.txt"), "x");
    await commitFile(first, "first.txt", "first night");
    const second = await ensureWorktree(clone, "2026-12-20-b", "black-5691", base, { root });
    expect(second).not.toBe(first);
    expect(run(first, "rev-parse", "--abbrev-ref", "HEAD")).toBe("hindsight/2026-12-20-a/black-5691");
    expect(run(second, "rev-parse", "--abbrev-ref", "HEAD")).toBe("hindsight/2026-12-20-b/black-5691");
    expect(run(second, "rev-parse", "HEAD")).toBe(base);
    expect(existsSync(join(second, "first.txt"))).toBe(false);
    // A rerun of the first night still finds its own worktree and work.
    expect(await ensureWorktree(clone, "2026-12-20-a", "black-5691", base, { root })).toBe(first);
    expect(existsSync(join(first, "first.txt"))).toBe(true);
  });

  it("sorts changed paths in code-unit order, as git does", async () => {
    const path = await ensureWorktree(clone, "night-1", "black-5", base, { root: join(temp.dir, "worktrees") });
    for (const name of ["b.py", "_c.py", "a.py", "B.py"]) {
      writeFileSync(join(path, name), "x");
    }
    expect(await changedFiles(path, base)).toEqual(["B.py", "_c.py", "a.py", "b.py"]);
  });

  it("lists every change against the base, and commits as Hindsight once", async () => {
    const path = await ensureWorktree(clone, "night-1", "black-3", base, { root: join(temp.dir, "worktrees") });
    expect(await changedFiles(path, base)).toEqual([]);
    mkdirSync(join(path, "tests", "hindsight"));
    writeFileSync(join(path, "tests", "hindsight", "test_b.py"), "x");
    writeFileSync(join(path, "tests", "test_a.py"), "changed");
    expect(await changedFiles(path, base)).toEqual(["tests/hindsight/test_b.py", "tests/test_a.py"]);
    const sha = await commitFile(path, "tests/hindsight/test_b.py", "Add test");
    expect(await commitFile(path, "tests/hindsight/test_b.py", "Add test")).toBe(sha);
    expect(run(path, "log", "-1", "--format=%an <%ae>|%s")).toBe("Hindsight <hindsight@users.noreply.github.com>|Add test");
    expect(await changedFiles(path, base)).toEqual(["tests/hindsight/test_b.py", "tests/test_a.py"]);
  });

  it("writes hs-test, keeps it out of git, and tests the worktree's code", async () => {
    const path = await ensureWorktree(clone, "night-1", "black-4", base, { root: join(temp.dir, "worktrees") });
    // Make the clone's copy differ, as the editable install would point at it.
    mkdirSync(join(clone.dir, "src", "black"), { recursive: true });
    writeFileSync(join(clone.dir, "src", "black", "__init__.py"), "WHERE = 'clone'\n");
    writeFileSync(join(path, "src", "black", "__init__.py"), "WHERE = 'worktree'\n");
    // A stand-in python: runs `-m pytest` as a real Python script that reports which black it imported.
    const fakePython = join(temp.dir, "python");
    writeFileSync(
      fakePython,
      '#!/bin/sh\nshift 2\nexec python3 -c "import black, os, sys; print(black.WHERE, black.__file__, sys.argv[1:]); print(\'cache\', os.environ[\'BLACK_CACHE_DIR\'] == os.environ[\'XDG_CACHE_HOME\'], os.path.isdir(os.environ[\'BLACK_CACHE_DIR\']))" "$@"\n',
      { mode: 0o755 },
    );
    const script = await writeHsTest(path, fakePython, undefined, BLACK.cacheEnv);
    await writeHsTest(path, fakePython, undefined, BLACK.cacheEnv);
    expect(statSync(script).mode & 0o111).not.toBe(0);
    const exclude = readFileSync(run(path, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), "utf8");
    expect(exclude.split("\n").filter((line) => line === "/hs-test")).toHaveLength(1);
    expect(exclude.split("\n").filter((line) => line === "/hs-expect-fail")).toHaveLength(1);
    expect(statSync(join(path, "hs-expect-fail")).mode & 0o111).not.toBe(0);
    expect(await changedFiles(path, base)).toEqual(["src/black/__init__.py"]);
    const result = await exec(script, ["tests/x.py"], { cwd: path, timeoutMs: 10_000, env: { PATH: process.env.PATH } });
    expect(result.stdout).toContain(`worktree ${join(path, "src", "black", "__init__.py")} ['-W', 'ignore::pytest.PytestDeprecationWarning', 'tests/x.py']`);
    // Each run gets its own black cache dir, removed afterwards.
    expect(result.stdout).toContain("cache True True");
  });
});

describe("hs-expect-fail", () => {
  let temp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    temp = tempDir("expect-fail-");
    // A fake hs-test: prints its arguments and exits with $FAKE_CODE, as pytest would.
    writeFileSync(join(temp.dir, "hs-test"), '#!/bin/sh\necho "pytest output for $*"\nexit "$FAKE_CODE"\n', { mode: 0o755 });
    writeFileSync(join(temp.dir, "hs-expect-fail"), hsExpectFailScript(temp.dir), { mode: 0o755 });
  });
  afterEach(() => temp.remove());

  const run = (code: number) =>
    exec(join(temp.dir, "hs-expect-fail"), ["tests/t.py", "-q"], {
      cwd: temp.dir,
      timeoutMs: 10_000,
      env: { PATH: process.env.PATH, FAKE_CODE: String(code) },
    });

  it("exits 0 when pytest exits 1: the bug reproduces", async () => {
    const result = await run(1);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("pytest output for tests/t.py -q");
    expect(result.stdout).toContain("OK, the test failed");
  });

  it("exits 1 when pytest exits 0: the bug was not reproduced", async () => {
    const result = await run(0);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("pytest output for tests/t.py -q");
    expect(result.stdout).toContain("NOT REPRODUCED, the test passed");
  });

  it.each([
    [2, "a test file could not be collected"],
    [3, "internal error"],
    [4, "called wrongly"],
    [5, "no tests were collected"],
    [127, "did not finish normally"],
  ])("exits 2 with a one-line reason when pytest exits %i", async (code, reason) => {
    const result = await run(code);
    expect(result.code).toBe(2);
    const last = result.stdout.trim().split("\n").at(-1);
    expect(last).toContain("hs-expect-fail: CANNOT RUN");
    expect(last).toContain(reason);
    expect(last).toContain(`(pytest exited ${code})`);
  });

  it("calls the worktree's hs-test by its quoted absolute path", () => {
    expect(hsExpectFailScript("/w/it's")).toContain("'/w/it'\\''s/hs-test' \"$@\"\n");
  });
});

describe("hsTestScript", () => {
  it("puts the worktree's src first and runs pytest with pytest's own deprecations ignored", () => {
    expect(PYTEST_ARGS).toEqual(["-W", "ignore::pytest.PytestDeprecationWarning"]);
    expect(hsTestScript("/w/it's", "/env/bin/python", BLACK.cacheEnv)).toBe(
      [
        "#!/bin/sh",
        "# Written by Hindsight for this worktree; never committed.",
        "PYTHONPATH='/w/it'\\''s/src'${PYTHONPATH:+:$PYTHONPATH}",
        "PYTHONDONTWRITEBYTECODE=1",
        'cache=$(mktemp -d "${TMPDIR:-/tmp}/hs-cache-XXXXXX") || exit 3',
        'BLACK_CACHE_DIR="$cache"',
        'XDG_CACHE_HOME="$cache"',
        "export PYTHONPATH PYTHONDONTWRITEBYTECODE BLACK_CACHE_DIR XDG_CACHE_HOME",
        "'/env/bin/python' -m pytest -W ignore::pytest.PytestDeprecationWarning \"$@\"",
        "status=$?",
        'rm -rf "$cache"',
        'exit "$status"',
        "",
      ].join("\n"),
    );
  });

  it("sets no cache variables for a target without them, such as packaging", () => {
    const script = hsTestScript("/w", "/env/bin/python", PACKAGING.cacheEnv);
    expect(script).toBe(
      [
        "#!/bin/sh",
        "# Written by Hindsight for this worktree; never committed.",
        "PYTHONPATH='/w/src'${PYTHONPATH:+:$PYTHONPATH}",
        "PYTHONDONTWRITEBYTECODE=1",
        "export PYTHONPATH PYTHONDONTWRITEBYTECODE",
        "exec '/env/bin/python' -m pytest -W ignore::pytest.PytestDeprecationWarning \"$@\"",
        "",
      ].join("\n"),
    );
    expect(script).not.toMatch(/BLACK|cache/i);
    expect(() => hsTestScript("/w", "/p", ["X; rm -rf /"])).toThrow('hs-test: "X; rm -rf /" is not an environment variable name');
  });

  describe("the flag, run through hs-test", () => {
    let temp: ReturnType<typeof tempDir>;
    let python: string;
    beforeEach(() => {
      temp = tempDir("hs-flag-");
      python = writeFakePytest(temp.dir);
    });
    afterEach(() => temp.remove());

    /** Runs the suite at a commit of `mode` through hs-test, with the flag or (as before D54) without. */
    async function suite(mode: string, flag: boolean): Promise<TestRun> {
      writeFileSync(join(temp.dir, "pytest-mode"), mode);
      const script = hsTestScript(temp.dir, python);
      writeFileSync(join(temp.dir, "hs-test"), flag ? script : script.replace(` ${PYTEST_ARGS.join(" ")}`, ""), { mode: 0o755 });
      const run = await runTests(temp.dir, "tests", 10_000);
      return { ...run, durationMs: 0 };
    }

    it("changes no result at the current HEAD, and keeps the project's own warnings", async () => {
      const head = await suite("head", true);
      expect(head).toEqual(await suite("head", false));
      expect(head.status).toBe("fail");
      expect(head.tests.map((t) => `${t.id}:${t.outcome}`)).toEqual(["tests.test_a::test_ok:passed", "tests.test_a::test_bug:failed"]);
      const own = await suite("own-warning", true);
      expect(own).toEqual(await suite("own-warning", false));
      expect(own.counts).toMatchObject({ passed: 0, failed: 2 });
    });

    it("lets an older base's suite run where it stopped with an INTERNALERROR before", async () => {
      const before = await suite("old", false);
      expect(before.status).toBe("cannot_run");
      expect(before.reason).toMatch(/^no test report \(exit 3\): ENOENT/);
      expect(await suite("old", true)).toEqual(await suite("head", true));
    });
  });
});

describe("ensureEnv", () => {
  let temp: ReturnType<typeof tempDir>;
  const clone = (): Clone => ({ dir: join(temp.dir, "clone"), config: BLACK });
  const BASE = "0123456789abcdef0123";

  beforeEach(() => {
    temp = tempDir("env-");
  });

  afterEach(() => temp.remove());

  function recording(fail?: string): { exec: Exec; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      exec: async (command, args) => {
        const line = [command, ...args].join(" ");
        calls.push(line);
        const failed = fail !== undefined && line.includes(fail);
        return { code: failed ? 1 : 0, stdout: "", stderr: failed ? "install broke" : "", timedOut: false };
      },
    };
  }

  it("builds once per base with uv, then reuses it", async () => {
    const { exec: fake, calls } = recording();
    const root = join(temp.dir, "envs");
    const env = await ensureEnv(BLACK, clone(), BASE, { root, exec: fake, hasUv: true, log: () => undefined });
    expect(env.dir).toBe(join(root, "black-0123456789ab"));
    expect(env.python).toBe(join(env.dir, "bin", "python"));
    expect(readFileSync(join(env.dir, ENV_MARKER), "utf8")).toBe(`${BASE}\n`);
    expect(calls).toEqual([
      `git checkout --quiet --detach ${BASE}`,
      `uv venv --quiet --python python3.12 ${env.dir}`,
      `uv pip install --quiet --python ${env.python} -e .[d] --group tests pytest-cov`,
    ]);
    await ensureEnv(BLACK, clone(), BASE, { root, exec: fake, hasUv: true });
    expect(calls).toHaveLength(3);
  });

  it("leaves no marker when the install fails", async () => {
    const { exec: fake } = recording("install");
    const root = join(temp.dir, "envs");
    await expect(ensureEnv(BLACK, clone(), BASE, { root, exec: fake, hasUv: false })).rejects.toThrow(
      "could not build the environment for ayushks1ngh/black at 0123456789ab",
    );
    expect(existsSync(join(envDir(BLACK, BASE, root), ENV_MARKER))).toBe(false);
  });

  it("installs packaging with no extras as `-e .`, its test group and pytest-cov", async () => {
    const { exec: fake, calls } = recording();
    const root = join(temp.dir, "envs");
    const env = await ensureEnvAt(PACKAGING, join(temp.dir, "src-copy"), BASE, { root, exec: fake, hasUv: true });
    expect(env.dir).toBe(join(root, "packaging-0123456789ab"));
    expect(calls).toEqual([
      `uv venv --quiet --python python3.12 ${env.dir}`,
      `uv pip install --quiet --python ${env.python} -e . --group test pytest-cov`,
    ]);
    expect(installCommands(PACKAGING, "/e", false).at(-1)).toEqual(["/e/bin/python", "-m", "pip", "install", "--quiet", "-e", ".", "--group", "test", "pytest-cov"]);
  });

  it("uses venv and pip 25.1 or later without uv", () => {
    const config: TargetConfig = { ...BLACK, install: { extras: "", groups: [], packages: [] } };
    expect(installCommands(config, "/e", false)).toEqual([
      ["python3.12", "-m", "venv", "/e"],
      ["/e/bin/python", "-m", "pip", "install", "--quiet", "--upgrade", "pip>=25.1"],
      ["/e/bin/python", "-m", "pip", "install", "--quiet", "-e", "."],
    ]);
  });
});
