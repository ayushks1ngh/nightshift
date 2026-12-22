# Submission checklist

**Deadline:** Wed 23 Dec 2026, 23:59 IST. **Our target:** 18:00 IST.

## Repository

- [x] Public, MIT licence, README.
- [x] SonarQube gate passes on `main` (`ayushks1ngh_nightshift`).
- [x] No secrets committed. Check again just before submitting: `git grep -nE "github_pat_[A-Za-z0-9]|ghp_[A-Za-z0-9]{20}|sq[pua]_[a-f0-9]{20}"` must return nothing.
- [ ] Branch `submission/final` reviewed, pushed, PR opened, CI and SonarQube green, merged by a person.
- [ ] Official night evidence committed: `runs/<night>/night-shift.log`, `morning-report.md`, events.
- [ ] README: demo video link and team section filled in.
- [ ] EVALUATION.md: the official night and fork PR #4 added, with real numbers only.

## Evidence

- [ ] Official night log, at least 6 hours from its first to its last timestamp (checked by reading the log, not assumed).
- [x] Live pull-the-plug evidence (night `2026-12-21-ayushks1ngh-black`).
- [ ] `npm run demo:plug` passes on a clean clone: `git clone … && npm ci && npm run demo:plug`.
- [x] Fork PRs #1–#4 with CI and the gate green.

## Video (3:00 or less)

- [ ] Shows Tirion building the project.
- [ ] Shows the agents running: the official night's log and the morning report.
- [ ] Shows the pull-the-plug test.
- [ ] No secrets on screen; uploaded (YouTube unlisted or Drive), and the link works in a private window.

## Form (WeMakeDevs project page)

- [ ] Repo URL: https://github.com/ayushks1ngh/nightshift
- [ ] SonarQube project: https://sonarcloud.io/project/overview?id=ayushks1ngh_nightshift
- [ ] Demo video URL.
- [ ] Feedback form submitted.
- [ ] Optional: X or LinkedIn post links (best social post prize).
- [ ] Team members added: Ayush Kr. Singh, Khushwant Sanwalot, Harshil Makhija.

## After the event

- [ ] Revoke the GitHub fine-grained token and the SonarQube token used for the build.
