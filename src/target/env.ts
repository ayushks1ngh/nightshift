import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoName, type TargetConfig } from "./config.js";
import { exec as realExec, execOk, onPath, type Exec } from "./exec.js";
import { git, type Clone } from "./git.js";

export const DEFAULT_ENVS_ROOT = ".omega/envs";
export const ENV_MARKER = ".hindsight-env-done";

const INSTALL_MS = 20 * 60_000;

/** A Python environment built once per base commit. */
export interface TargetEnv {
  dir: string;
  python: string;
}

export interface EnvOptions {
  root?: string;
  exec?: Exec;
  /** Whether `uv` is available; looked up on `PATH` by default. */
  hasUv?: boolean;
  log?: (message: string) => void;
}

export function envDir(config: TargetConfig, base: string, root = DEFAULT_ENVS_ROOT): string {
  return resolve(root, `${repoName(config.fork)}-${base.slice(0, 12)}`);
}

type Command = [string, ...string[]];

/** The commands that build the venv at `dir` and install the clone into it, with `uv` or with pip. */
export function installCommands(config: TargetConfig, dir: string, useUv: boolean): Command[] {
  const python = join(dir, "bin", "python");
  const what = [`.${config.install.extras}`, ...config.install.groups.flatMap((g) => ["--group", g]), ...config.install.packages];
  if (useUv) {
    return [
      ["uv", "venv", "--quiet", "--python", config.python, dir],
      ["uv", "pip", "install", "--quiet", "--python", python, "-e", ...what],
    ];
  }
  return [
    [config.python, "-m", "venv", dir],
    // `--group` needs pip 25.1 or later.
    [python, "-m", "pip", "install", "--quiet", "--upgrade", "pip>=25.1"],
    [python, "-m", "pip", "install", "--quiet", "-e", ...what],
  ];
}

/**
 * Builds the environment for `base` at `<root>/<repo>-<base12>`: checks the clone out at `base` and
 * installs it editable with its test dependencies. A marker file written last says it is done, so it
 * is reused across bugs and restarts; a failed or interrupted build leaves no marker and is redone.
 */
export async function ensureEnv(config: TargetConfig, clone: Clone, base: string, options: EnvOptions = {}): Promise<TargetEnv> {
  const run = options.exec ?? realExec;
  return buildEnv(config, clone.dir, base, options, async () => {
    await git(run, clone.dir, ["checkout", "--quiet", "--detach", base]);
  });
}

/**
 * `ensureEnv` for a workspace that is already at `base`, such as a backtest's history-free copy: the
 * same venv at `<root>/<repo>-<base12>`, one per base, installed from `sourceDir` instead of the clone.
 */
export async function ensureEnvAt(config: TargetConfig, sourceDir: string, base: string, options: EnvOptions = {}): Promise<TargetEnv> {
  return buildEnv(config, sourceDir, base, options, async () => undefined);
}

async function buildEnv(
  config: TargetConfig,
  sourceDir: string,
  base: string,
  options: EnvOptions,
  checkout: () => Promise<void>,
): Promise<TargetEnv> {
  const run = options.exec ?? realExec;
  const dir = envDir(config, base, options.root);
  const env = { dir, python: join(dir, "bin", "python") };
  if (existsSync(join(dir, ENV_MARKER))) {
    return env;
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(resolve(dir, ".."), { recursive: true });
  const useUv = options.hasUv ?? onPath("uv");
  options.log?.(`building the ${config.key} environment at ${dir} with ${useUv ? "uv" : "pip"}`);
  try {
    await checkout();
    for (const [command, ...args] of installCommands(config, dir, useUv)) {
      await execOk(run, command, args, { cwd: sourceDir, timeoutMs: INSTALL_MS });
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`could not build the environment for ${config.key} at ${base.slice(0, 12)}: ${(error as Error).message}`, {
      cause: error,
    });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ENV_MARKER), `${base}\n`);
  return env;
}
