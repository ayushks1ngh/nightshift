# Task 03b: structured answers without `--output-schema`

You are on branch `feat/reproduce` of Hindsight. Read `AGENTS.md` and `src/tirion/`.

## Problem

The first real night failed at every triage with:

```
cli: --output-schema is not supported for provider `claude_code` model `claude-opus-5-5`
(provider drops structured output or the model lacks json_mode); pick a provider and model
that support --output-schema, or run without it
```

The crew runs Tirion on the `claude_code` provider (the user's Claude plan), so `--output-schema` cannot be used.

## Fix

1. **Answer modes.** The Tirion runner gets an option `answerMode: "native" | "fenced"`, defaulting to `"fenced"`.
   - `native` is today's behaviour: `--output-schema` and `structured_output`.
   - `fenced` does not pass `--output-schema`. It appends to the prompt a short instruction: finish the answer with exactly one fenced code block tagged `json`, containing an object that matches the schema. The schema is shown inline.
2. **Parsing.** In `fenced` mode, read `final_text` from the result file, take the **last** fenced `json` block, parse it, and validate it against the same JSON schema file.
   - Use `ajv` (add it as a dependency) or a small validator covering the keywords our schemas use. Pick whichever keeps the code smaller, and say which you chose.
   - The model never decides validity; code does.
3. **Repair.** If the block is missing, does not parse or fails validation, resume the **same session** once with a short repair prompt that quotes the exact validation error and asks for only the corrected JSON block. If that also fails, throw an error naming the session id and the validation error.
4. **Cost.** Include both launches' costs in the ledger, as today.
5. **Tests.** Fakes only:
   - a fenced answer that is valid;
   - two blocks, where the last one is used;
   - no block, then repaired;
   - invalid twice, which throws;
   - native mode unchanged.

   Extend `test/fixtures/fake-tirion.mjs` with a fenced scenario. Coverage stays above 80%.
6. **Docs.** Add a decision to `DECISIONS.md`: Claude-plan Tirion has no structured-output support, so answers are fenced JSON validated by our code. Update `ARCHITECTURE.md` section 6.

## Rules

- Commit on `feat/reproduce`. Do not push.
- Don't open `.env`. Don't change CI or Sonar files or coverage thresholds.

## Done when

`npm run lint && npm test` pass. Finish with the files changed and test results.
