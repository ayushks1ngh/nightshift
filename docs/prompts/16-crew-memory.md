# Task 16: crew memory, lessons that carry across nights, with Omega memory

Read `AGENTS.md` (rule 1: **only `@future-agi/omega-*`, never `@omega/*`**) and `docs/DECISIONS.md`, then the Tirion prompt builders in `src/roles/` and `src/tirion/`. Work on branch `submission/final` and commit there. **Do not push or open a pull request.**

## What to build

1. **Install `@future-agi/omega-memory`.** Pin the version that npm reports as latest. Check that its `engines` setting accepts our Node.
2. **A lesson store per target** at `.omega/memory/<target>.json`, using its `FileMemoryStore`.
3. **Record lessons only from rejections that code has proved.** Write each lesson with a code template; never copy bug report text into a lesson. Examples:
   - The Verifier rejected a test because it failed for the wrong reason, or with a setup error: `AVOID: reproduction tests that fail with <error class> (setup), not the reported behaviour`.
   - The Fixer's checks rejected a fix: `AVOID: changing <path pattern>`, `AVOID: changing stable output; put style changes behind a Preview feature`, `AVOID: fixes that change the suite's results (<n> new failures)`.
   - A gate failure: `AVOID: <Sonar rule key>: <rule name>`.
   - A Skeptic regression, if task 14 is present: `AVOID: <one-line intent of the test that found it>`.

   Use `recordOperationalLesson(store, { content, tags: [target, role, kind], importance, agentId: "hindsight-<role>" })`. It deduplicates, ranks lessons below taught policy, and expires them after 14 days.
4. **Recall.** Before each Tirion prompt for a role, recall at most 5 live lessons for that target and role. Add them as a short "Lessons from earlier nights" block, as data. Cap the block at 800 characters.
5. **Report.** Add a section "Lessons learned tonight", with new and refreshed lessons and how often each has been seen, and a section "Lessons used", listing which prompts got which lessons. Expired lessons are purged at the start of each night with the package's purge helper. Log the count.
6. **Safety.**
   - A lesson's content is built only from fixed templates and values checked by code: rule keys, error class names, paths inside the target repo, and numbers.
   - Truncate and strip anything else.
   - Add a test that tries to put a bug report's text into a lesson and fails to.

## Rules

- Tests: recording, deduplication, expiry, recall per role, the prompt block, the report sections, and the injection test.
- Record the decision in `DECISIONS.md`.
- Update `docs/SPONSOR_TECHNOLOGY.md` §2 to say that `omega-memory` is used, and where. Only state what is true.
- `npm run lint && npm test` must pass, with coverage above 80%.
- Don't open `.env`. Don't change our CI, Sonar files or coverage thresholds.
