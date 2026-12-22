# Improvement roadmap

What we plan to change, ranked by how much it matters, from the [audit](AUDIT_REPORT.md).
- **P0:** must be done before submitting.
- **P1:** gains the most points for the time it takes.
- **P2:** only if there is time and it is safe.
- **P3:** after the event.

Every code change is written by Tirion from a prompt in `docs/prompts/`, then reviewed and checked. Nothing is merged unless the SonarQube gate passes.

| ID | Item | Effort | Impact | Depends on | Sponsor tech | Regression risk | Status |
|---|---|---|---|---|---|---|---|
| **P0-1** | Single-instance lock per ledger. Takes over a stale lock, so `kill -9` then a restart still works; a second run exits 3. | S | High: stops duplicate Tirion runs and git races | – | Omega (safe restarts) | Medium: touches night start-up. Covered by the existing pull-the-plug tests plus new ones. | **Done**: task 12, by Tirion; verified |
| **P0-2** | `npm run demo:plug`: a one-command pull-the-plug proof with a verdict computed from the ledger and journal; no tokens needed | S | High: judges run this test themselves | P0-1 | Omega | Low: a new command | **Done**: task 12, by Tirion; verified |
| **P0-3** | Official night of 6+ hours, with its log, morning report and evidence committed under `runs/` | – (runs overnight) | Required | Quota; laptop awake | All three | None | 21 Dec 21:30 → 22 Dec 07:00 |
| **P0-4** | Demo video of 3 minutes or less: Tirion building, the crew running, pull-the-plug | M | Required; 10 points | P0-2, P0-3 | All three | None | User, 22 Dec |
| **P0-5** | Fill in the README links (video, SonarQube) and the team section; feedback form; submission | S | Required | P0-4 | – | None | User |
| **P1-1** | HTML morning report (`morning-report.html` next to the `.md`). One card per bug: failing test → culprit → fix → gate. A "what went wrong" section first; stops grouped by reason; a cost total. | M | High: the Best Morning Report bonus, and it shows well in the demo | – | – | Low: new output only | After the night (Tirion) |
| **P1-2** | Mermaid architecture and workflow diagrams in the README and ARCHITECTURE.md | S | Medium: readability for judges | – | – | None | **Done** in this branch |
| **P1-3** | Crew lessons with `@future-agi/omega-memory`. Each rejection decided by code (wrong failure reason, fix touched tests, broke stable style, gate failed) becomes an operational lesson per target via `recordOperationalLesson`: deduplicated, below taught policy, expires after 14 days. Live lessons go into the next Tirion prompt; the report lists "lessons learned tonight". | M | Medium–High: real Omega memory, and it gets better across nights | – | Omega memory | Medium: changes the prompts of live nights; backtests run without lessons | **Built** (task 16, D59); not yet run on a real night |
| P2-1 | Gate polish: even when the gate passes, give Tirion one round to clear new SonarQube findings rated MINOR or above | S | Medium: SonarQube fixes visible at night | – | SonarQube + Tirion | Low | Only if time |
| P2-2 | Upgrade to `omega-core` 1.9.0 | S | Low | – | Omega | Medium: API drift two days before the deadline | **Deferred** |
| P2-3 | A second target (a YAML library) to show the crew is general | L | Medium | – | – | Medium | **Deferred** |
| P3-1 | Run bugs in parallel within a night (several worktrees) | L | Throughput | P0-1 | Omega | High | After the event |
| P3-2 | Score the triage agent on a labelled set of past issues | M | Trust | – | – | Low | After the event |
| P3-3 | Install as a GitHub App, with a scheduled nightly run in CI | L | Adoption | – | – | Medium | After the event |
| P3-4 | Turn triage refusals into a "needs info" comment draft for a person to post | S | Usefulness | – | – | Low | After the event |

## Not doing, and why

- **Changing the SonarQube gate or coverage settings:** forbidden by the hackathon rules and by our own rule 5.
- **Staging a gate failure for the demo:** "staged demos" lead to disqualification. If the official night produces a real failed gate, we'll show that.
- **Auto-merging:** the crew never merges. That is the product's promise, not something we haven't got to yet.
