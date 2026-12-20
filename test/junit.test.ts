import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attributes, decodeXml, isNode, parseJunit, stripTags } from "../src/target/junit.js";
import { countTests, runTests } from "../src/target/run-tests.js";
import { HS_TEST } from "../src/target/hs-test.js";
import { tempDir } from "./helpers.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/junit/${name}.xml`, import.meta.url));
const xml = (name: string) => readFileSync(fixture(name), "utf8");

describe("parseJunit", () => {
  it("reads a passing run", () => {
    expect(parseJunit(xml("pass"))).toEqual({
      tests: [{ id: "test_sample.TestFormat::test_passes", outcome: "passed", message: "", text: "" }],
      collectionErrors: [],
    });
  });

  it("reads failures, errors, parameters and skips, decoding the text", () => {
    const { tests, collectionErrors } = parseJunit(xml("fail"));
    expect(collectionErrors).toEqual([]);
    expect(tests.map((t) => [t.id, t.outcome])).toEqual([
      ["test_sample.TestFormat::test_passes", "passed"],
      ["test_sample.TestFormat::test_wrong_output", "failed"],
      ["test_sample::test_errors", "error"],
      ["test_sample::test_param[a]", "passed"],
      ["test_sample::test_param[b]", "failed"],
      ["test_sample::test_skipped", "skipped"],
    ]);
    const wrong = tests[1];
    expect(wrong?.message).toContain("AssertionError: assert 'x = (1,)\\n' == 'x = 1,\\n'\n");
    expect(wrong?.text).toContain('>       assert got == "x = 1,\\n"');
    expect(wrong?.text).toContain("test_sample.py:9: AssertionError");
    expect(tests[2]?.message).toBe('failed on setup with "RuntimeError: fixture <setup> & failed"');
    expect(tests[5]?.message).toBe("not today");
  });

  it("reads an error-only run", () => {
    const { tests } = parseJunit(xml("error"));
    expect(tests).toHaveLength(1);
    expect(tests[0]?.outcome).toBe("error");
    expect(tests[0]?.text).toContain("E       RuntimeError: fixture <setup> & failed");
  });

  it("puts a module that could not be collected apart", () => {
    const report = parseJunit(xml("collection-error"));
    expect(report.tests).toEqual([]);
    expect(report.collectionErrors).toHaveLength(1);
    expect(report.collectionErrors[0]).toMatchObject({ id: "test_broken", outcome: "error", message: "collection failure" });
    expect(report.collectionErrors[0]?.text).toContain("ModuleNotFoundError: No module named 'black_does_not_exist'");
  });

  it("keeps CDATA as written and handles self-closing results", () => {
    const report = parseJunit(
      `<testsuite><testcase classname='a.b' name='t'><failure message='m'><![CDATA[x < y &amp; z]]> &lt;b&gt;</failure></testcase>` +
        `<testcase classname="a.b" name="s"><skipped/></testcase></testsuite>`,
    );
    expect(report.tests).toEqual([
      { id: "a.b::t", outcome: "failed", message: "m", text: "x < y &amp; z <b>" },
      { id: "a.b::s", outcome: "skipped", message: "", text: "" },
    ]);
  });

  it("refuses text that is not a JUnit report", () => {
    expect(() => parseJunit("<html></html>")).toThrow("not a JUnit report");
  });
});

describe("attributes and stripTags", () => {
  it("reads both quote styles, spaces around =, and odd names", () => {
    expect(attributes(` a="1" b = '2' x:y.z-w_0="&lt;3&gt;" e="" q="it's" r='say "hi"'`)).toEqual({
      a: "1",
      b: "2",
      "x:y.z-w_0": "<3>",
      e: "",
      q: "it's",
      r: 'say "hi"',
    });
  });

  it("skips text that is not a quoted pair", () => {
    expect(attributes("")).toEqual({});
    expect(attributes("novalue other = bare a=\"ok\"")).toEqual({ a: "ok" });
    expect(attributes("a=\"open b='x'")).toEqual({ b: "x" });
    expect(attributes("a='open b='x'")).toEqual({ a: "open b=" });
    expect(attributes("a=\"never closed")).toEqual({});
    expect(attributes("=\"no name\" b=\"1\"")).toEqual({ b: "1" });
    expect(attributes("a=\"1\" a=\"2\"")).toEqual({ a: "2" });
  });

  it("stays fast on hostile input", () => {
    const long = "a".repeat(200_000);
    const started = Date.now();
    expect(attributes(`${long} ${"b= ".repeat(50_000)}'${long}`)).toEqual({});
    expect(attributes(long)).toEqual({});
    expect(stripTags("<".repeat(200_000))).toBe("<".repeat(200_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("removes tags and keeps a < that is never closed", () => {
    expect(stripTags("")).toBe("");
    expect(stripTags("a<b>c</b>d")).toBe("acd");
    expect(stripTags("<<x>y")).toBe("y");
    expect(stripTags("a<>b")).toBe("ab");
    expect(stripTags("x > y < z")).toBe("x > y < z");
    expect(stripTags("<a>tail < open")).toBe("tail < open");
  });
});

describe("decodeXml and isNode", () => {
  it("decodes entity and character references", () => {
    expect(decodeXml("&lt;&gt;&amp;&quot;&apos;&#10;&#x41;&nope;")).toBe("<>&\"'\nA&nope;");
  });

  it("matches pytest node ids against JUnit ids", () => {
    expect(isNode({ id: "tests.hindsight.test_black_1::test_x" }, "tests/hindsight/test_black_1.py::test_x")).toBe(true);
    expect(isNode({ id: "tests.test_format.TestX::test_y[a.b]" }, "tests/test_format.py::TestX::test_y[a.b]")).toBe(true);
    expect(isNode({ id: "tests.test_format::test_y" }, "tests/test_format.py::test_z")).toBe(false);
  });
});

describe("runTests", () => {
  let temp: ReturnType<typeof tempDir>;

  beforeEach(() => {
    temp = tempDir("runtests-");
  });

  afterEach(() => temp.remove());

  /** A fake hs-test that logs its arguments, copies `report` to --junitxml, and exits with `code`. */
  function fakeHsTest(report: string | undefined, code: number, sleep = 0): void {
    const copy = report === undefined ? "" : `cp '${fixture(report)}' "$xml"`;
    writeFileSync(
      join(temp.dir, HS_TEST),
      [
        "#!/bin/sh",
        `echo "$@" > '${join(temp.dir, "args")}'`,
        'for a in "$@"; do case "$a" in --junitxml=*) xml="${a#--junitxml=}";; esac; done',
        copy,
        sleep > 0 ? `sleep ${sleep}` : "",
        "echo pytest says hi",
        `exit ${code}`,
      ].join("\n"),
    );
    chmodSync(join(temp.dir, HS_TEST), 0o755);
  }

  it("passes the selector and pytest options, and reports a pass", async () => {
    fakeHsTest("pass", 0);
    const run = await runTests(temp.dir, "tests/x.py::t", 10_000);
    expect(run.status).toBe("pass");
    expect(run.counts).toEqual({ total: 1, passed: 1, failed: 0, error: 0, skipped: 0 });
    expect(run.output).toContain("pytest says hi");
    expect(run.durationMs).toBeGreaterThanOrEqual(0);
    expect(readFileSync(join(temp.dir, "args"), "utf8")).toMatch(/^tests\/x\.py::t -p no:cacheprovider --junitxml=\S+junit\.xml$/m);
  });

  it("reports a failing run with every test", async () => {
    fakeHsTest("fail", 1);
    const run = await runTests(temp.dir, ["a", "b"], 10_000);
    expect(run.status).toBe("fail");
    expect(run.counts).toEqual({ total: 6, passed: 2, failed: 2, error: 1, skipped: 1 });
  });

  it("is cannot_run on a collection error, even with exit 1", async () => {
    fakeHsTest("collection-error", 1);
    const run = await runTests(temp.dir, "t", 10_000);
    expect(run.status).toBe("cannot_run");
    expect(run.reason).toContain("collection error in test_broken");
  });

  it.each([2, 3, 4, 5])("is cannot_run when pytest exits %i", async (code) => {
    fakeHsTest("pass", code);
    const run = await runTests(temp.dir, "t", 10_000);
    expect(run).toMatchObject({ status: "cannot_run", reason: `pytest exited ${code}` });
  });

  it("is cannot_run for an unknown exit code", async () => {
    fakeHsTest("pass", 9);
    expect((await runTests(temp.dir, "t", 10_000)).status).toBe("cannot_run");
  });

  it("is cannot_run without a report", async () => {
    fakeHsTest(undefined, 1);
    const run = await runTests(temp.dir, "t", 10_000);
    expect(run.status).toBe("cannot_run");
    expect(run.reason).toContain("no test report (exit 1)");
  });

  it("is cannot_run when the time limit is hit", async () => {
    fakeHsTest("pass", 0, 5);
    const run = await runTests(temp.dir, "t", 300);
    expect(run).toMatchObject({ status: "cannot_run", reason: "timed out after 0 s" });
  });

  it("counts outcomes", () => {
    expect(countTests([])).toEqual({ total: 0, passed: 0, failed: 0, error: 0, skipped: 0 });
  });
});
