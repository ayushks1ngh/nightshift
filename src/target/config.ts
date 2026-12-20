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
  /** The target's own tests. */
  testDir: string;
  /** Where reproduction tests go, one new file per bug. */
  reproDir: string;
}

/** `pip install -e ".<extras>"`, the dependency groups, and extra packages. */
export interface InstallSpec {
  extras: string;
  groups: readonly string[];
  packages: readonly string[];
}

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
    testDir: "tests",
    reproDir: "tests/hindsight",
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
