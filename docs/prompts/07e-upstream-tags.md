# Task 07e: the fork has no release tags, so the Locator never runs

You are on branch `feat/robust-night` of Hindsight. Read `AGENTS.md`, `src/target/git.ts`, `src/target/config.ts` and `src/roles/locator.ts`.

## What the first real night showed

Every live bug logged `locate: not a regression: no release tag to compare with`. The fork `ayushks1ngh/black` has **0 tags**: it was created with "copy the default branch only", which drops tags. `psf/black` has all its release tags (`26.12.0`, `26.10.1`, …). So the crew can never name "the commit that caused it", which is one of its three promised outputs.

## Do

1. When the target clone is set up or refreshed, fetch the release tags **read-only** from the upstream repository named in the target config:
   - `git fetch --no-recurse-submodules --tags https://github.com/<upstream>.git`, or a refspec limited to `refs/tags/*`;
   - with no credentials: it's a public read, and the GitHub token must not be sent to upstream;
   - only into the local clone. **Never push tags to the fork.**
   - Use the retry helper from task 07.
2. If fetching the tags fails, log it and continue: the locator then says "no release tag" as before. It must not end the night.
3. Do the same for the backtest workspaces only if they need tags. They don't bisect, so probably not; say what you found.
4. Test it against a local "upstream" repo in a temp dir: tags appear in the clone, and none are pushed to the fork remote.
5. Add a decision to `DECISIONS.md`.

Commit on `feat/robust-night`. Do not push. Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. `npm run lint && npm test` must pass.
