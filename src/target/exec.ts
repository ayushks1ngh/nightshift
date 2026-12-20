import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

export interface ExecOptions {
  cwd?: string;
  timeoutMs: number;
  /** Replaces the environment when given; otherwise the child inherits ours. */
  env?: NodeJS.ProcessEnv;
}

export interface ExecResult {
  /** The exit code, or -1 when the process was killed or could not start. */
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a program without a shell. Never throws for a failing program; check `code`. */
export type Exec = (command: string, args: readonly string[], options: ExecOptions) => Promise<ExecResult>;

export const exec: Exec = (command, args, options) =>
  new Promise((resolve) => {
    // Its own process group, so a timeout kills the program's children too (pytest workers, sleep).
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });

/** Runs a program and returns its stdout; throws a clear error when it fails or times out. */
export async function execOk(run: Exec, command: string, args: readonly string[], options: ExecOptions): Promise<string> {
  const result = await run(command, args, options);
  if (result.code === 0 && !result.timedOut) {
    return result.stdout;
  }
  const what = [command, ...args].join(" ");
  if (result.timedOut) {
    throw new Error(`"${what}" timed out after ${Math.round(options.timeoutMs / 1000)} s`);
  }
  throw new Error(`"${what}" failed with exit ${result.code}: ${tail(result.stderr || result.stdout)}`);
}

// Names of variables that may hold a secret: tokens, keys, passwords.
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|(^|_)KEY$|_KEY_/i;

/**
 * Our environment without anything that looks like a secret, for the target's code: the tests run
 * code that Tirion wrote from a stranger's report, so they never see `GITHUB_TOKEN` or `SONAR_TOKEN`.
 */
export function withoutSecrets(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)));
}

/** The last few lines of a program's output, for an error message. */
export function tail(text: string, lines = 5): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

/** True when an executable called `name` is in one of the `PATH` directories. */
export function onPath(name: string, path: string = process.env.PATH ?? ""): boolean {
  return path
    .split(delimiter)
    .filter((dir) => dir !== "")
    .some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}
