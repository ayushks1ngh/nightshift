# Competitor research

This page compares Hindsight with two groups:
- **Established tools and research systems** that resolve or reproduce issues.
- **Other projects** built on the same stack (Omega, Tirion and SonarQube).

Every claim names its source. Where we couldn't check something, we say so. We don't claim to be the first to do any single step: bug reproduction, bisect and automated repair all have earlier work. What we claim is narrower, and we can show it on a real project.

## 1. Established tools and research

| System | What it does | Failing test first? | Finds the culprit commit? | Quality gate before review? | Runs unattended on a backlog? | Source |
|---|---|---|---|---|---|---|
| SWE-bench | A benchmark of real GitHub issues, scored by the maintainers' hidden tests | No; it is the benchmark | No | No | n/a | arXiv:2310.06770 (Oct 2023) |
| SWE-agent | An agent–computer interface for an LLM to edit and test repos | Sometimes, as the agent chooses | No | No | One issue per run | arXiv:2405.15793 (May 2024) |
| AutoCodeRover | Code search over the program structure, then a patch | Optional | No | No | One issue per run | arXiv:2404.05427 (Apr 2024) |
| Agentless | A fixed pipeline: localise, repair, then pick a patch using reproduction tests | Generates reproduction tests to pick a patch | No | No | One issue per run | arXiv:2407.01489 (Jul 2024) |
| OpenHands | An open platform for software-developer agents | As the agent chooses | No | No | Per task | arXiv:2407.16741 (Jul 2024) |
| LIBRO | An LLM writes a test that reproduces a bug report | **Yes**, which is its whole goal | No | No | No | arXiv:2209.11515 (Sep 2022) |
| SWT-Bench | A benchmark for agents writing tests that reproduce issues | **Yes** | No | No | n/a | arXiv:2406.12952 (Jun 2024) |
| `git bisect run` | Binary search for the commit that changed a test's result | Needs a test you supply | **Yes** | No | No | git documentation |
| Hosted coding agents (GitHub Copilot coding agent, Devin and others) | Assign an issue, get a PR | As the agent chooses | No | Whatever your CI runs | Per assigned issue | Vendor docs; not checked in depth here |

**What these show:**
- Reproducing a bug with a test (LIBRO, SWT-Bench) and fixing it (SWE-agent, AutoCodeRover, Agentless) are both well studied.
- None of the systems above combines all of these:
  1. A **frozen failing test**, checked by code to fail on the default branch for the reported reason.
  2. **`git bisect` with that same test** to name the culprit commit.
  3. **A SonarQube quality gate** on the fix before a person sees it.
  4. An **unattended night over a whole backlog**, which survives crashes and pauses for quota.
  5. A **morning report** that says what went wrong as well as what worked.

Hindsight's contribution is that combination, with a durable runtime and honest reporting. It isn't a new repair algorithm.

## 2. Other projects on the same stack

There are two sources:
- **Our sweep of 299 entry READMEs,** made on 17–18 Dec 2026. The notes are not committed to this repo. One README can mention several themes.
- **A fresh GitHub search on 21 Dec 2026** (`gh search repos "omega tirion"`, created on or after 16 Dec), which found about 45 more recent repos.

| Theme (299-entry sweep) | Entries | Share |
|---|---|---|
| SonarQube tech-debt or issue clean-up | 115 | 38% |
| Multi-chore "repo janitor" crews, mostly built around SonarQube | 40 | 13% |
| Unchanged scaffold or empty repo | 36 | 12% |
| Mutation testing, test adequacy | 23 | 8% |
| Flaky tests | 15 | 5% |
| **Bug backlog: reproduce and fix** | **5** | **2%** |

**Patterns that judges will see many times** (share of the 299 READMEs that mention each):

| Pattern | Share |
|---|---|
| Checkpoints or a journal | 69% |
| A morning report | 67% |
| The pull-the-plug test | 44% |
| Scout, Fixer and Verifier roles | about 40% |
| A seeded or deliberately broken toy target | 17% |
| A fork of a real open-source project | 10% |
| A link to a demo video | 3% |

Crash safety, a morning report and a Fixer role are what every entry has. They won't make us stand out.

### Closest projects

All were checked on 21 Dec 2026 by reading their READMEs.

| Project | Chore | Target | Evidence of real results | How it differs from Hindsight |
|---|---|---|---|---|
| ALWIN4710/culprit | Bug reports → reproducing test, bisect, explanation | Not stated | README only (23 KB repo, last push 17 Dec) | The same idea, at an early stage; no fixes or PRs shown |
| iftikar0016/proof-by-morning | Backlog → failing test, fix, a "Skeptic" with 6 checks, draft PRs | "a small Vitest repository" | Shows a pipeline | Toy target; no bisect; no comparison with maintainers' fixes |
| urooj-vX/Noxx | Issues → reproduce, repair, verify (Python) | Any repo, in VMs | README: "real Tirion has never run in a VM, the LLM path is a mock" | Its README calls it a prototype |
| Maheswar-Sah00/Antibody | Replays past bugs against today's code, verifies repairs | Local JS projects | SonarQube link, CI, hosted checks | Similar to our backtest; no live open issues |
| Ishank307/witness-shift | Mutations → Tirion writes tests that catch them | SRE policy code | A 6 h 10 min run, 19 tests, HTML morning report, video | Very polished; a different chore (test adequacy, not bugs) |
| MohanaKrishna090033/graveyard-shift | SonarQube issues on a JS fork; Stryker checks the tests | A public fork | Dashboard, all three Omega packages, a tokenless try-out | A different chore (Sonar debt); stronger on Omega package coverage |
| Harbinder04/night-shift-hack | Go data races: reproduce, repair, verify | "a bundled, deliberately racy counter fixture" | A runnable investigation | Toy target |

## 3. Where Hindsight stands

**Evidence we have** (from [EVALUATION.md](EVALUATION.md)):
- **A real target with real open bugs:** psf/black. The bugs are ones its own maintainers have open; we planted none.
- **Four fix PRs on our fork,** each with CI and the SonarQube gate green. We rechecked each one independently:
  - each test fails before its fix and passes after;
  - the full suite went from 905 to 906 tests;
  - formatting 247 standard-library files gave 0 stable-output differences.
- **A backtest against the maintainers' hidden fixes:**
  - our fix matches the maintainers' in 4 of 7;
  - our test agrees with the maintainers' real fix in 6 of 8;
  - each case is scored by code.
- **A live `kill -9` during a real Tirion fix,** then a correct resume: one push, one PR.
- **Honest reporting:** the morning report says what was stopped and why, including our own mistakes (for example "3694 out of scope was wrong").

**Where we are weaker than the best rivals:**
- **Presentation.**
  - Witness Shift has an HTML morning report, results at the top of its README and a recorded video.
  - Graveyard Shift has a dashboard and a one-command tokenless try-out.
  - Fixes in roadmap: P0-2 (`npm run demo:plug`), P1-1 (HTML report), P0-4 (video).
- **Omega package coverage.** We use `omega-core` only; some rivals use all three packages. Fix: roadmap P1-3 (`omega-memory` lessons).
- **Culprit commit.** We haven't yet shown a culprit commit found in a live run. No live bug so far was a regression with a passing older release, so bisect has named a culprit only in tests. The report says so.

## 4. Positioning

> Most entries clean up what a scanner found. Hindsight works through what **users** reported. It turns each report into a test that fails, finds the commit that caused it, writes a fix that SonarQube has passed, and checks itself against the maintainers' own fixes.
