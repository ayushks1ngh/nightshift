# Task 06: pause for the model quota, and the README for judges

Read `AGENTS.md`, `docs/PRD.md`, `docs/ARCHITECTURE.md` and `docs/DECISIONS.md`, then `src/`. Tasks 01–05 are merged.

## Work on a branch

Create `feat/quota-readme` from the latest `main`. Commit there. **Do not push and do not open a pull request.**

## 1. Pause the night when the model quota runs out

While building this crew, a Tirion run stopped with exit code 1. Its result file held:

```json
"error": "quota exhausted; resets in 3h 44m (2026-12-21 02:00)",
"claude_limit": { "kind": "five_hour", "resets_at_ms": 1797798600000 }
```

The crew runs on the user's Claude plan, which has a rolling usage window. During an unattended night this must not fail bugs or end the night.

- **Detect it.** In `src/tirion/`, a run whose result has `claude_limit.resets_at_ms`, or an `error` starting with `quota exhausted`, throws a distinct `QuotaExhaustedError` carrying the reset time. Parse `resets in …` only as a fallback.
- **Pause the whole night.** The night runner catches it, at any step, and does **not** stop the bug: the bug keeps its state and checkpoint. Then it:
  - logs `model quota exhausted; pausing until <local time>`;
  - records a `quota_pause` event in the ledger;
  - sleeps until the reset time plus 2 minutes, with the 10-minute heartbeat continuing;
  - then resumes the same bug and step, with the same Tirion session id and `--resume-existing`.
- **Waiting gate polls** carry on during the pause; they use no model.
- **The deadline wins.** If the reset is after the night's stop time, the night ends cleanly, writes the morning report, and says so in it.
- **Morning report:** a "Model quota pauses" line with the count and total minutes paused.
- **Tests,** with an injected clock and the fake Tirion:
  - quota on reproduce, pause, resume, success;
  - quota with a reset after the deadline, ending cleanly;
  - killed during a pause and restarted, which keeps waiting for the stored reset time rather than starting at once.

## 2. README for the judges

Rewrite `README.md`. Judges read it first. Keep it short and honest:

1. **What Hindsight is,** in two sentences, and the end state from `docs/PRD.md` section 1.
2. **How it uses each tool,** one short paragraph each:
   - **Omega:** the durable workflow per bug, checkpoints, the journaled effects, CommandSubagentRunner supervising Tirion, resume after `kill -9`;
   - **Tirion:** it wrote this repo, task by task (point to `docs/prompts/`), and does triage, reproduction and fixes at night;
   - **SonarQube Cloud:** the gate on every PR of this repo (with a badge for `ayushks1ngh_nightshift`) and on every fix the crew proposes on `ayushks1ngh/black`; fixes go back to Tirion until the gate passes; nothing merges without a person.
3. **A diagram:** copy the system view from `ARCHITECTURE.md`.
4. **How to run:** setup, `npm run preflight`, `npm run night -- --target ayushks1ngh/black --until 07:00`, `--backtest`, `npm run report`, `--demo`.
5. **Evidence:** a placeholder section listing what will be linked:
   - the night logs in `runs/`;
   - morning reports;
   - the backtest scorecard;
   - the pull-the-plug test (`test/pull-the-plug.test.ts`);
   - an example of a SonarQube gate failing and Tirion fixing it: PR #3 of this repo, where the reliability rating went from D to A.

   Leave clearly marked `TODO` lines for links the team adds after the official run. **Never invent results.**
6. **Safety:**
   - read-only on upstream;
   - never mentions upstream issues on GitHub;
   - bug reports are untrusted;
   - Tirion never holds the GitHub token;
   - the quality gate is never changed.
7. **Tools used:** Tirion (main), Omega, SonarQube Cloud, Claude Code (research, planning, prompts, review and repository operations), GitHub Actions.
8. **Licence:** MIT.

## 3. Docs

- Add a decision for the quota pause to `DECISIONS.md`.
- Update the pre-flight checklist in `docs/TASKS.md`: the quota line now reads "don't build with Tirion during the 5 hours before an official run".

## Rules

- Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub.

## Done when

`npm run lint && npm test` pass with coverage above 80%; everything is committed on `feat/quota-readme`. Finish with the files changed and test results.
