/** What the crew needs to know about one target project. */
export interface TargetConfig {
  /** The `--target` value: our fork, `owner/repo`. */
  key: string;
  /** Where bug reports are read from. Read-only: we never write there. */
  upstream: string;
  /** Our fork, where fixes are proposed. */
  fork: string;
  defaultBranch: string;
  /** Issues with all of these labels are bug reports. */
  bugLabels: readonly string[];
  sonarProjectKey: string;
  /**
   * False for a target set up for backtests only: its fork has no CI workflow and it has no SonarQube
   * project yet, so a live night refuses to start (D57). Live by default.
   */
  live?: boolean;
  /** The Python interpreter the environment is built with. */
  python: string;
  install: InstallSpec;
  /** The target's own code: a fix changes files here. */
  sourceDir: string;
  /** The target's own tests. */
  testDir: string;
  /** Where reproduction tests go, one new file per bug. */
  reproDir: string;
  /**
   * The package the target's code is imported as. When set, the Locator skips a commit where
   * `import <name>` does not load that commit's own code (D16).
   */
  importName?: string;
  /**
   * Environment variables `hs-test` points at a temp dir of its own per run, for a target that caches
   * results between runs (black's `BLACK_CACHE_DIR`), so one commit's cache is never read by another's.
   */
  cacheEnv?: readonly string[];
  /** The project's own contribution rules, shown to Tirion in the triage, reproduce and fix prompts (D41). */
  projectRules: string;
  /** What the prompts say about the project: what it is, what counts as a bug, how a test calls it (D57). */
  prompts: PromptText;
  /** For a target whose style changes go behind a preview mode first: how to tell preview tests (D41). */
  preview?: PreviewRules;
  /** Closed upstream bugs with the merged PR that fixed each; the pre-flight check of the backtest miner reads them (D52, D64). */
  knownFixes: readonly [KnownFix, ...KnownFix[]];
}

/** A closed upstream bug and the merged PR that fixed it. */
export interface KnownFix {
  issue: number;
  pr: number;
}

/** The target's own words in the prompts; everything else in them is the same for every target. */
export interface PromptText {
  /** What the project is, after its name: `psf/black, the Python code formatter`. */
  about: string;
  /** The triage prompt's `bug` kind, after "`bug`: ". */
  bug: string;
  /** The triage prompt's `out_of_scope` kind, after "`out_of_scope`: ". */
  outOfScope: string;
  /** The triage prompt's `area` choices, one `- ` line each, from the schema's enum. */
  areas: string;
  /** How the reproduction test calls the project: step 3 of the reproduce prompt. */
  testApi: string;
}

/** How to tell, by code, whether a test runs under the target's preview style. */
export interface PreviewRules {
  /** Matches a test file's text that turns preview on, such as `# flags: --preview` or `Mode(preview=True)`. */
  testText: RegExp;
  /** Matches the ids of the suite's own preview tests. */
  testId: RegExp;
  /** How a test turns preview on, for the Verifier's message. */
  howTo: string;
}

/** `pip install -e ".<extras>"`, the dependency groups, and extra packages. */
export interface InstallSpec {
  /** `[d]`, or empty for none. */
  extras: string;
  groups: readonly string[];
  packages: readonly string[];
}

/** Black's stability policy, from its documentation ("The Black Code Style" and "Contributing"). */
const BLACK_RULES = [
  "- Black's stable style changes only once a year, in the January major release. Between those releases, formatting valid code without `--preview` must give exactly the same output as before.",
  "- So a formatting (style) change goes behind a new or existing `Preview` feature in `src/black/mode.py`, applied only when it is on (`Preview.<feature> in mode`), and is tested with a test data case whose first line is `# flags: --preview`, or with `black.Mode(preview=True)`.",
  "- Exceptions, which may change the stable style at once: a crash, output that is not valid Python or whose AST differs from the input's, and unstable formatting (formatting black's own output again changes it).",
  "- A regression is an exception too: stable output that changed by accident in a recent release, such as a change meant for preview that was not gated behind its `Preview` check. The report names the release where the output changed, or shows the earlier output. It is fixed in the stable style by restoring the earlier stable output.",
  "- Triage: a request to change the stable style (a style preference, or a new style for valid code) is `not_bug`, unless it is one of the exceptions. A style defect that a `Preview` feature can fix is a `bug` with the `area` `style`; a regression is a `bug` with the `area` `regression`.",
  "- Reproduce: for a `style` bug, format with preview on (`black.Mode(preview=True)` or a `# flags: --preview` case), so the test fails now and passes once a preview feature fixes it. Never assert a new stable output. For a `regression`, format without preview and assert the earlier stable output.",
  "- Fix: never change the stable output. Put a style fix behind a `Preview` feature; only the exceptions may be fixed in the stable style. A regression fix restores the earlier stable output for the reported input (for example by gating the accidental change behind its `Preview` check) and changes no other stable output.",
].join("\n");

const BLACK_PROMPTS: PromptText = {
  about: "the Python code formatter",
  bug:
    "a formatting or parsing defect in black that a unit test can show, for example wrong output from `black.format_str`, unstable formatting, or an error on valid input. " +
    "A concrete defect in a preview or unstable feature is a `bug` too: a crash, wrong output, or unstable output under `--preview`, `--unstable` or a preview feature such as `string_processing`. " +
    "A defect in black's own logic for discovering files, applying include, exclude, `extend-exclude`, `force-exclude` and `.gitignore` rules, or reading its configuration (`pyproject.toml`) is a `bug` too, when a test with temporary files and directories can show it; " +
    "that code is black's own (for example `gen_python_files` and `_path_is_ignored` in `src/black/files.py`).",
  outOfScope:
    "a problem that depends on a particular operating system, editor or editor plugin, CI service, way of installing or packaging black, or on concurrency (parallel runs, locking, timing), so a test with temporary files cannot show it; " +
    "or a design discussion or request about what a preview style should become (rather than a concrete defect in what it does now).",
  areas: [
    "- `style`: the output is valid, keeps the AST and is stable, but is formatted wrongly;",
    "- `regression`: the stable output (without preview) changed by accident in a recent release, and the report names that release or shows the earlier output; the fix restores the earlier output. A change the maintainers meant to make is not a regression;",
    "- `crash`: black raises an error, or refuses valid input;",
    "- `invalid_output`: the output is not valid Python, or its AST differs from the input's;",
    "- `unstable`: formatting black's own output again changes it;",
    "- `other`: anything else, or when the kind is not `bug`.",
  ].join("\n"),
  testApi:
    "Use black's public API, `black.format_str(source, mode=black.Mode(...))` with the options the report uses (target versions, line length, preview features), or black's own test helpers in `tests/util.py`. Put the input code in the test file itself.",
};

/** packaging's rules, from its documentation, `CONTRIBUTING.rst` and its pytest and mypy settings in `pyproject.toml`. */
const PACKAGING_RULES = [
  "- packaging implements PyPA specifications: version specifiers (PEP 440), dependency specifiers and environment markers (PEP 508), wheel and sdist filenames, platform compatibility tags, core metadata, SPDX license expressions and `pylock.toml`.",
  "- A behaviour is a bug when it disagrees with the specification or with packaging's documented behaviour. The test quotes, in a comment, the rule of the specification or the documentation that it checks.",
  "- Keep the public API and its type annotations as they are; mypy runs in strict mode, so new code is fully annotated.",
  "- The suite runs with `filterwarnings = error`, `--strict-markers` and `-p no:tmpdir`. So a test must not use the `tmp_path` or `tmpdir` fixtures, must not emit any warning, and must not add a pytest marker.",
  "- Triage: a feature request or a design discussion is `not_bug`. A platform-detection bug that needs a particular operating system or hardware to show is `out_of_scope`.",
].join("\n");

const PACKAGING_PROMPTS: PromptText = {
  about: "the Python library that implements PyPA's packaging specifications",
  bug: "a defect in packaging that a unit test can show: a result that disagrees with the specification it implements or with packaging's documentation, for example a version, specifier, marker, requirement, tag, filename, metadata field, license expression or `pylock.toml` that is parsed, compared, normalized or validated wrongly, or an error on valid input.",
  outOfScope:
    "a platform-detection problem that needs a particular operating system, C library (glibc or musl version) or hardware to show, or a problem that depends on a way of installing packaging or on another tool, so a unit test cannot show it.",
  areas: [
    "- `crash`: packaging raises an error, or refuses valid input;",
    "- `regression`: the behaviour changed by accident in a recent release, and the report names that release or shows the earlier behaviour;",
    "- `other`: a wrong result, anything else, or when the kind is not `bug`.",
  ].join("\n"),
  testApi:
    "Use packaging's public API (for example `packaging.version.Version`, `packaging.specifiers.SpecifierSet`, `packaging.markers.Marker`, `packaging.requirements.Requirement`, `packaging.utils`, `packaging.tags` or `packaging.metadata`) with the inputs the report uses, written in the test file itself. Do not use the `tmp_path` or `tmpdir` fixtures (the suite runs with `-p no:tmpdir`), emit no warning, and add no pytest marker.",
};

const TARGETS: Readonly<Record<string, TargetConfig>> = {
  "ayushks1ngh/black": {
    key: "ayushks1ngh/black",
    upstream: "psf/black",
    fork: "ayushks1ngh/black",
    defaultBranch: "main",
    bugLabels: ["T: bug"],
    sonarProjectKey: "ayushks1ngh_black",
    python: "python3.12",
    install: { extras: "[d]", groups: ["tests"], packages: ["pytest-cov"] },
    sourceDir: "src",
    testDir: "tests",
    reproDir: "tests/hindsight",
    importName: "black",
    cacheEnv: ["BLACK_CACHE_DIR", "XDG_CACHE_HOME"],
    projectRules: BLACK_RULES,
    prompts: BLACK_PROMPTS,
    preview: {
      testText: /--preview|--unstable|\bpreview\s*=\s*True|\bunstable\s*=\s*True|\bPreview\.\w+/,
      testId: /preview/i,
      howTo: "`black.Mode(preview=True)` or a test data case whose first line is `# flags: --preview`",
    },
    knownFixes: [
      { issue: 458, pr: 5518 },
      { issue: 638, pr: 5660 },
      { issue: 3497, pr: 5558 },
      { issue: 5721, pr: 5748 },
    ],
  },
  "ayushks1ngh/packaging": {
    key: "ayushks1ngh/packaging",
    upstream: "pypa/packaging",
    fork: "ayushks1ngh/packaging",
    defaultBranch: "main",
    bugLabels: ["bug"],
    sonarProjectKey: "ayushks1ngh_packaging",
    // No CI workflow on the fork and no SonarQube project yet: backtests only (D57).
    live: false,
    python: "python3.12",
    install: { extras: "", groups: ["test"], packages: ["pytest-cov"] },
    sourceDir: "src",
    testDir: "tests",
    reproDir: "tests/hindsight",
    importName: "packaging",
    projectRules: PACKAGING_RULES,
    prompts: PACKAGING_PROMPTS,
    knownFixes: [{ issue: 928, pr: 931 }],
  },
};

export function knownTargets(): string[] {
  return Object.keys(TARGETS);
}

/** The config for a `--target` value. Throws for a target we have no config for. */
export function getTarget(key: string): TargetConfig {
  const config = TARGETS[key];
  if (config === undefined) {
    throw new Error(`unknown target "${key}"; known targets: ${knownTargets().join(", ")}`);
  }
  return config;
}

/** Whether a live night may run on the target: it has fork CI and a SonarQube project (D57). */
export const isLive = (config: TargetConfig): boolean => config.live !== false;

/** Why a live night refuses to start on a backtest-only target (D57). */
export const backtestOnlyMessage = (config: TargetConfig): string =>
  `${config.key} is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)`;

/** The upstream repositories of every known target, for the upstream-mention guard. */
export const knownUpstreams = (): string[] => Object.values(TARGETS).map((config) => config.upstream);

/** The repository name: `black` for `psf/black`. */
export function repoName(ownerRepo: string): string {
  return ownerRepo.split("/")[1] ?? ownerRepo;
}
