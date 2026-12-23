# Submission checklist

**Deadline:** Wed 23 Dec 2026, 18:00 IST.

## Repository

- [x] Public, MIT licence, README.
- [x] SonarQube gate passes on `main` (`ayushks1ngh_nightshift`).
- [x] No secrets committed. Check again just before submitting: `git grep -nE "github_pat_[A-Za-z0-9]|ghp_[A-Za-z0-9]{20}|sq[pua]_[a-f0-9]{20}"` must return nothing.
- [x] Branch `submission/final` reviewed, pushed and merged as PR #14 after CI and SonarQube were green; night 2's results followed in PR #15.
- [x] Official night evidence committed: `runs/2026-12-21-ayushks1ngh-black-3/` (`night-shift.log`, `morning-report.md`).
- [x] README: demo video link and team section filled in.
- [x] EVALUATION.md: the official night and fork PR #4 added, with real numbers only.

## Evidence

- [x] Official night log read, not assumed: restarted at 00:32:23, then ran to 06:41:33 IST (6 h 9 min) with no further restart.
- [x] Live pull-the-plug evidence (night `2026-12-21-ayushks1ngh-black`).
- [x] `npm run demo:plug` passes on a clean clone: `git clone … && npm ci && npm run demo:plug` (23 Dec, `e903a8d`, no tokens set).
- [x] Fork PRs #1–#4 with CI and the gate green.

## Video (3:00 or less)

- [ ] Shows Tirion building the project.
- [ ] Shows the agents running: the official night's log and the morning report.
- [ ] Shows the pull-the-plug test.
- [ ] No secrets on screen; uploaded (YouTube unlisted or Drive), and the link works in a private window.

## Form (WeMakeDevs project page)

- [ ] Repo URL: https://github.com/ayushks1ngh/nightshift
- [ ] SonarQube project: https://sonarcloud.io/project/overview?id=ayushks1ngh_nightshift
- [x] Demo video URL: https://www.youtube.com/watch?v=ns2i5u7pQI0 (1 min 32 s, opens without signing in).
- [ ] Feedback form submitted.
- [ ] Optional: X or LinkedIn post links (best social post prize).
- [ ] Team members added: Ayush Kr. Singh, Khushwant Sanwalot, Harshil Makhija.

## After the event

- [ ] Revoke the GitHub fine-grained token and the SonarQube token used for the build.
