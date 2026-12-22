# Task 19: a second target, pypa/packaging (backtest first)

Read `AGENTS.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/target/config.ts` and every place that reads the target config. Work on branch `target/packaging` and commit there. **Do not push or open a pull request.**

Hindsight has only ever run on psf/black. Add **pypa/packaging** as a second target, and remove anything that silently assumes black. The fork `ayushks1ngh/packaging` exists: it is public, and Actions are off. For now this target runs **backtests only**. It has no CI workflow and no SonarQube project yet, so a live night on it must refuse to start, with a clear message (see 3).

## 1. The target entry

| Field | Value |
|---|---|
| `key` / `fork` | `ayushks1ngh/packaging` |
| `upstream` | `pypa/packaging` |
| `defaultBranch` | `main` |
| `bugLabels` | `["bug"]` |
| `sonarProjectKey` | `ayushks1ngh_packaging` |
| `python` | `python3.12` |
| `install` | no extras; dependency group `test`; extra package `pytest-cov`. Make sure an empty extras string installs `-e .` correctly. |
| `sourceDir` | `src` |
| `testDir` | `tests` |
| `reproDir` | `tests/hindsight` |
| `knownFix` | issue 928, fixed by PR 931 |
| `preview` | none |

**`projectRules`, in plain words:**
- packaging implements PyPA specifications: version specifiers (PEP 440), dependency specifiers and markers (PEP 508), wheel and sdist filenames, platform compatibility tags, core metadata, SPDX license expressions and `pylock.toml`.
- A behaviour is a bug when it disagrees with the specification or with the documented behaviour. Quote the spec rule that the test checks.
- Keep the public API and its type annotations; mypy runs in strict mode.
- The suite runs with `filterwarnings = error`, `--strict-markers`, and `-p no:tmpdir`. So tests must not use `tmp_path` or `tmpdir`, must not emit warnings, and must not add markers.
- Feature requests and design discussions are `not_bug`. Platform-detection bugs that need a specific OS or hardware are `out_of_scope`.

## 2. Remove assumptions about black

Search `src/` for black-specific behaviour that runs for every target. Examples to look for:
- the Locator's own-black problem check (`ownBlackProblem`);
- preview and stable-style checks;
- the 247-file stable corpus, if the crew runs it;
- `hs-test` details;
- prompts that say "black";
- report wording.

Make each one apply only when the config asks for it: for example, `preview` present, or an explicit `formatterChecks` flag on black's entry. Add tests showing that a packaging night never runs black-only checks.

## 3. Live nights need CI and SonarQube

Add an optional config field, such as `live: false`, for targets without fork CI or a SonarQube project. A live night on such a target exits 2 with: `<target> is set up for backtests only: add the fork's CI workflow and a SonarQube project first (see README)`. `--backtest` works. `--demo` is unaffected. The pre-flight check should treat the push-access, workflow and SonarQube checks as "not needed for backtests" for such a target, with the backtest miner check still required.

## 4. Check it for real (without tokens)

You have no tokens, and you must not look for any. The pre-flight check and the miner, which need `GITHUB_TOKEN`, will be run afterwards by a person. Make them runnable as:
- `npm run preflight -- --target ayushks1ngh/packaging`
- `npm run night -- --target ayushks1ngh/packaging --backtest --mine-only --fresh --ledger <tmp>`

Add `--mine-only` if it doesn't exist: it lists the cases found and their bases, then exits with no Tirion calls.

What you can check yourself, offline from GitHub: clone `https://github.com/pypa/packaging.git` (public, read-only) into a temporary folder, build the environment the way the crew does (`ensureEnvAt`), and run the baseline (`ensureBaseline`) with a temporary ledger. Paste that real output into the decision you add to `DECISIONS.md`. **Don't run Tirion on this target in this task:** a real night is using the model quota.

## 5. Docs

- README, "Use it on your project": list packaging as the second supported example.
- `docs/ARCHITECTURE.md`: describe the per-target checks.

## Rules

- Never write to pypa/packaging.
- Don't open `.env`, and never print tokens.
- Don't change CI, Sonar files or coverage thresholds.
- Never open or change `/home/ayush/nightshift/.omega/night.sqlite`: a real night is running on it.
- `npm run lint && npm test` must pass, with coverage above 80%.
