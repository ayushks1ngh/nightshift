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
  /** The Python interpreter the environment is built with. */
  python: string;
  install: InstallSpec;
  /** The target's own code: a fix changes files here. */
  sourceDir: string;
  /** The target's own tests. */
  testDir: string;
  /** Where reproduction tests go, one new file per bug. */
  reproDir: string;
  /** The project's own contribution rules, shown to Tirion in the triage, reproduce and fix prompts (D41). */
  projectRules: string;
  /** For a target whose style changes go behind a preview mode first: how to tell preview tests (D41). */
  preview?: PreviewRules;
  /** A recent closed upstream bug and the merged PR that fixed it; the pre-flight check of the backtest miner reads it (D52). */
  knownFix: { issue: number; pr: number };
}

/** How to tell, by code, whether a test runs under the target's preview style. */
export interface PreviewRules {
  /** Matches a test file's text that turns preview on, such as `# flags: --preview` or `Mode(preview=True)`. */
  testText: RegExp;
  /** Matches the ids of the suite's own preview tests. */
  testId: RegExp;
}

/** `pip install -e ".<extras>"`, the dependency groups, and extra packages. */
export interface InstallSpec {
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
    projectRules: BLACK_RULES,
    preview: {
      testText: /--preview|--unstable|\bpreview\s*=\s*True|\bunstable\s*=\s*True|\bPreview\.\w+/,
      testId: /preview/i,
    },
    knownFix: { issue: 5836, pr: 5837 },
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

/** The repository name: `black` for `psf/black`. */
export function repoName(ownerRepo: string): string {
  return ownerRepo.split("/")[1] ?? ownerRepo;
}
