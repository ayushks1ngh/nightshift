# Task 11: the backtest miner finds nothing when it reads with the fork-only token

Read `AGENTS.md`, `src/backtest/miner.ts`, `src/github/api.ts` and `src/net/`. You are on branch `fix/miner-graphql`, made from `main`. Commit there. **Do not push or open a pull request.** This blocks tonight's official run, so keep the change focused.

## What the rehearsal showed

The deadline rehearsal ran out of live bugs and tried to fill the night with backtest cases:

```
backtest: skipping upstream issue 4950: no merged pull request of the project references it   (x92)
backtest: found 0 case(s) among 92 closed bug(s) since 2025-12-21
nothing left to fill the night with
```

The same miner found 10 cases on 20 Dec, before `GITHUB_TOKEN` was set. The cause, checked by hand: with our **fine-grained token, which is scoped to the fork only**, GitHub's REST issue timeline for psf/black **omits `cross-referenced` events**. Issue 5836, for example, shows 2 events with the token and 3 without, the missing one being the link to merged PR 5837. The miner only looks there, so it sees no fix for any issue.

GitHub's GraphQL API, called **with the same token**, does return the link:

```graphql
{ repository(owner:"psf", name:"black") { issue(number:5836) {
    closedByPullRequestsReferences(first:5) { nodes { number merged mergeCommit { oid } } } } } }
# -> nodes: [{ number: 5837, merged: true, ... }]
```

## Do

1. **Find each closed bug's fixing PR through GraphQL:** `closedByPullRequestsReferences`, with merged PRs only, read with the existing token.
   - Prefer batching: one query for a page of closed `T: bug` issues with their closing PRs, such as `repository.issues(states: CLOSED, labels: [...], first: 50, orderBy: {field: UPDATED_AT, direction: DESC})`, which fits the current "closed since" window. Or use aliases for many issues in one query.
   - Use the merge commit oid as before.
   - Keep the REST timeline only as a fallback for an issue that GraphQL gives nothing for.
   - Keep all current filters: merged into the same repo; the PR changes files under both `sourceDir` and the test dir; skip already scored. Choose the closing PR as now.
   - Use the retry helper; GraphQL errors come back in an `errors` array with HTTP 200, so handle those.
2. **Never fail silently.** If the miner looks at 20 or more issues and finds a fixing PR for none, log a warning: `backtest: found no fixing pull request for any of N closed bugs; the token may hide cross-references`. Add a pre-flight check, "Backtest miner", that reads one known recent closed bug through the same code path and passes if it finds its fixing PR.
3. **Tests** with a fake GraphQL endpoint: batched results, an `errors` array, pagination, the REST fallback, and the warning.
4. **Add a decision to `DECISIONS.md`.**

## Rules

Don't open `.env`. Don't change CI, Sonar files or coverage thresholds. Never write to GitHub; GraphQL here is queries only, never mutations. `npm run lint && npm test` must pass.
