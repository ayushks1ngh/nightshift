# Task 01: project skeleton and SonarQube CI

You are building Hindsight. Read `AGENTS.md` and `docs/ARCHITECTURE.md` first, and follow their rules.

## Goal

A TypeScript project skeleton whose tests, lint and SonarQube analysis (with coverage) run in GitHub Actions. No crew logic yet: that comes in later tasks.

## Work on a branch

Create the branch `feat/skeleton` from `main`. Commit there. **Do not push and do not open a pull request**: a person reviews and pushes.

## What to create

1. **`package.json`**: name `hindsight`, `"type": "module"`, `"engines": { "node": ">=22.18" }`, private. Scripts:
   - `build`: `tsc -p tsconfig.json`
   - `test`: vitest run with coverage
   - `lint`: eslint and `tsc --noEmit`
   - `night`: run `src/night.ts` with Node 22 (use `tsx`, or build first; your choice, but `npm run night -- --target owner/repo` must work)
2. **`tsconfig.json`**: strict mode on, `module` and `moduleResolution` set to `NodeNext`, target ES2023, `outDir` `dist`, `rootDir` `src`.
3. **Tests**: vitest with `@vitest/coverage-v8`. Coverage reporters must include `lcov`, written to `coverage/lcov.info`. Test files live in `test/`.
4. **Lint**: ESLint flat config (`eslint.config.js`) with `typescript-eslint` recommended rules.
5. **`src/log.ts`**: one function that formats a log line as `<ISO timestamp> [<bug id or "night">] <message>` and one that writes it to stdout. Take the clock as an optional parameter so tests are deterministic.
6. **`src/args.ts`**: parse `--target owner/repo` from argv. Reject a missing or malformed target with a clear error message. Pure function, no `process.exit` inside it.
7. **`src/night.ts`**: entry point. Parse args, log `night starting for <target>`, then log `nothing to do yet` and exit 0. On a bad argument, print the error and exit with code 2.
8. **Tests** in `test/` for `log.ts`, `args.ts` and `night.ts`'s main function, covering success and every error path. Aim for coverage above 90% on `src/`.
9. **`sonar-project.properties`**:
   ```
   sonar.organization=ayushks1ngh
   sonar.projectKey=ayushks1ngh_nightshift
   sonar.sources=src
   sonar.tests=test
   sonar.javascript.lcov.reportPaths=coverage/lcov.info
   ```
10. **`.github/workflows/ci.yml`**: on `push` to `main` and on `pull_request`. One job on `ubuntu-latest`:
    - `actions/checkout` with `fetch-depth: 0` (SonarQube needs full history);
    - `actions/setup-node` with `node-version-file: .nvmrc` and npm cache;
    - `npm ci`, `npm run lint`, `npm test`;
    - `SonarSource/sonarqube-scan-action` pinned to commit `df8fcbf68e4d0aa897a60b23717c13dec6bfe079` (tag v9.0.0), with `SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}` in `env`. No `SONAR_HOST_URL`: it is not needed for SonarQube Cloud.
    - `permissions: contents: read, pull-requests: read`.
11. **`.env.example`**: variable names only, no values: `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `SONAR_HOST_URL`, `GITHUB_TOKEN`.
12. **Docs**: update the "Commands" section of `AGENTS.md` (remove "not scaffolded yet"), the README's setup section with `npm ci` / `npm test` / `npm run night`, and tick the "Scaffold the TypeScript project" item in `docs/TASKS.md`.

## Rules for this task

- Do **not** install anything from the `@omega` scope. Omega packages come in a later task, from `@future-agi` only.
- Do **not** open, print or copy `.env`. It holds a real token.
- Creating `ci.yml` and `sonar-project.properties` is this task's job. After this task, rule 5 in `AGENTS.md` applies: don't edit them to make a check pass.
- Use current stable versions of every dev dependency, and commit `package-lock.json`.
- Keep functions small; no classes.

## Done when

- `npm ci && npm run lint && npm test` pass locally on Node 22.
- Coverage for `src/` is above 80% (aim for 90%), and `coverage/lcov.info` exists.
- `npm run night -- --target octocat/hello-world` prints two timestamped lines and exits 0; `npm run night` with no target exits 2 with a clear message.
- Everything is committed on `feat/skeleton`, with a clear commit message.

Finish by listing the files you created and the exact commands you ran with their results.
