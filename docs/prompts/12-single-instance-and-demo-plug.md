# Task 12: one night at a time, and a pull-the-plug proof anyone can run

Read `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/night.ts`, `src/night-runner.ts`, `src/demo.ts`, `src/preflight.ts` and `test/pull-the-plug.test.ts`. You are on branch `submission/final`, made from `main`. Commit there. **Do not push or open a pull request.**

## 1. A single-instance lock (a bug found in the audit)

Two `npm run night` processes for the same state directory both run the same night at once. In the audit, with `--demo 3`, both ran every step of every bug in parallel. The journal kept effects single (the second one logged "fake PR already open"), but on a real night each step would call Tirion twice and the git worktrees would race. Only `npm run preflight` checks for another night.

Add an exclusive lock per state directory (the ledger's directory; the demo state is separate):
- **Taking the lock:** create a lock file next to the ledger with `O_EXCL`. Write the pid, the start time, the night command line and the host into it.
- **Lock already held:** if its pid is alive and is a night process (check `/proc/<pid>/cmdline` where it exists; otherwise "alive" is enough), exit with code **3**: `another night is already running on this ledger (pid N, since <time>); not starting a second one`. No ledger writes happen before this check.
- **Stale lock:** if the pid is dead (for example after `kill -9`), take the lock over and log `took over a stale lock from pid N (not running)`. **Pull-the-plug must keep working:** kill -9, run again, and it resumes.
- **Release:** release the lock on normal exit, on errors, and on SIGINT and SIGTERM. A crash leaves a stale lock, which the next run takes over.
- **Scope:** `--backtest` runs and live nights on the same ledger share the lock; `npm run report` and `npm run scorecard` don't take it, since they only read.
- **Tests:**
  - a second process is refused while the first is alive, with exit 3 and no ledger rows written;
  - a stale lock is taken over;
  - the lock is released on normal exit;
  - the real `kill -9` pull-the-plug tests still pass.
- Add a decision to `DECISIONS.md`.

## 2. `npm run demo:plug`: the pull-the-plug proof in one command

The judges will run the pull-the-plug test themselves. Make it one command that needs no tokens, no Tirion and no network:

1. Use a **fresh scratch state directory** for each run, such as `.omega/demo-plug/<timestamp>/`, so it can be repeated. Make it a demo night with 3 bugs, using the existing demo steps.
2. Start the night as a **child process in its own process group**, so the kill really hits it. Wait until the log shows that bug 2 has started a step after bug 1 finished.
3. **SIGKILL the whole process group** and print `pulled the plug at <time> during <bug> <step>`.
4. **Start the same night again** and wait for it to finish.
5. **Print a verdict computed from the ledger and journal,** not from the log text:
   - for each bug, each step that finished before the kill has exactly one completion (not run again);
   - each bug has exactly one open-PR effect;
   - every bug ends at `pr_open`.

   Print a short table, and exit 0 only if every check holds.

Also add the lock check to it: while the night is running, a second start is refused with exit 3.

Keep the output short and readable; it will be shown on camera. Add tests for the verdict logic.

## 3. Docs

Add a "Try the pull-the-plug test yourself" section to the README, next to the quick start: `npm ci && npm run demo:plug`, with a sample of its real output. Run it yourself and paste the actual output; don't make it up.

## Rules

Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub. `npm run lint && npm test` must pass, with coverage above 80%.
