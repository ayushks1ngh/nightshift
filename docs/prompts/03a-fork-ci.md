# Task 03a: SonarQube CI on the black fork

You are working in a clone of `ayushks1ngh/black`, our fork of `psf/black`. It is the target of Hindsight, a night crew that proposes bug fixes as pull requests into this fork's `main`. SonarQube Cloud must analyse every such pull request with test coverage.

## Do

1. Add `.github/workflows/hindsight-ci.yml`, named `hindsight-ci`. It runs on `push` to `main` and on every `pull_request`. One job on `ubuntu-latest`:
   - `actions/checkout` with `fetch-depth: 0` and `persist-credentials: false`;
   - `actions/setup-python` with Python 3.12;
   - install black and its test dependencies the way the repo's own `tox.ini` / `pyproject.toml` do (the `tests` dependency group and the `d` extra), plus `pytest-cov`;
   - run the test suite with coverage of `src/black` and `src/blib2to3`, written as `coverage.xml`, skipping tests that need `jupyter` if those extras are not installed. Use `-n auto` if `pytest-xdist` is installed;
   - run `SonarSource/sonarqube-scan-action` pinned to commit `df8fcbf68e4d0aa897a60b23717c13dec6bfe079` (v9.0.0) with `SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}`;
   - `permissions: contents: read, pull-requests: read`.
2. Add `sonar-project.properties`:
   ```
   sonar.organization=ayushks1ngh
   sonar.projectKey=ayushks1ngh_black
   sonar.sources=src
   sonar.tests=tests
   sonar.python.version=3.11, 3.12, 3.13
   sonar.python.coverage.reportPaths=coverage.xml
   sonar.exclusions=tests/data/**
   ```
3. Run the same install and test command locally in a fresh virtual environment (`python3 -m venv .venv-hs`, Python 3.12; `.venv-hs` must not be committed: add it to `.git/info/exclude`, not to `.gitignore`). Report the wall time and the pass and fail counts. If some tests fail on a clean checkout, say which; do not change or skip them.
4. Commit both files on `main` with the message `Add Hindsight CI: tests with coverage and SonarQube analysis`. **Do not push.**

## Rules

- Change nothing else in the repository: no source, test, config or existing workflow changes.
- Never print or copy any token.

Finish with the commands you ran, the test wall time and counts, and the commit hash.
