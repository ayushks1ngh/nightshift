# Task 17: proof-carrying pull requests, where GitHub rechecks our claims

Read `src/roles/publisher.ts` and the fork's CI file, `hindsight-ci.yml`, which is used on fork `ayushks1ngh/black`. Work on branch `submission/final` and commit there. **Do not push anything, to either repo.** A person will review the workflow and push it to the fork.

## Why

Today the PR says that the test failed before the fix and passes after it, and our machine checked that. Make the claim **checkable by anyone on GitHub**: a CI job on the fork recomputes the proof from the PR itself, and shows a green or red "Hindsight proof" check.

## What to build

1. **`.hindsight/proof.json` in every PR the Publisher pushes.** It contains:
   - `bug`;
   - `base_sha`;
   - `frozen_test` (path, node id, sha256);
   - `fix_paths` (the changed source files);
   - `expected_failure_gist`;
   - `preview`: whether the test must run with preview, and how.

   Use the same values the Verifier and Fixer checked. Put no secrets and no upstream links in it.
2. **A workflow file in this repo, `fork-ci/hindsight-proof.yml`.** It runs on pull requests that contain `.hindsight/proof.json`, with Python 3.12 and black's test extras. It uses only the standard library and git, plus pytest. Its steps:
   1. The frozen test's sha256 matches `proof.json`.
   2. Check out `base_sha`'s versions of `fix_paths` only, keeping the test. The test must **fail**, and its output must contain the failure gist.
   3. Restore the PR head. The test must **pass**.
   4. Write a job summary table: check | expected | actual | ✓ or ✗.

   The job exits non-zero if any check fails. It needs no secrets: `permissions: contents: read`.
3. **Docs.** Add `fork-ci/README.md`, explaining how to add the workflow to a fork. Update the README's "Use it on your project" section, and update `docs/ARCHITECTURE.md`.
4. **Gate lane.** If the fork has the proof workflow, the gate lane waits for the "Hindsight proof" check as well as CI and SonarQube. A red proof stops the bug with that reason. A fork without the workflow keeps today's behaviour.

## Rules

- Tests: the `proof.json` content, the gate lane waiting on the proof check (green, red, and missing), and `actionlint`-style YAML sanity checks if a linter is available locally.
- Record the decision in `DECISIONS.md`.
- `npm run lint && npm test` must pass, with coverage above 80%.
- Don't open `.env`. Don't change this repo's CI, Sonar files or coverage thresholds.
