# Night Shift

Our entry for the [WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift), 17 to 23 December 2026.

**Hindsight** is a night crew of AI agents that turns a project's open bug reports into proof by morning: a failing test that shows the bug, the commit that caused it, and a fix that SonarQube has passed, waiting for a person to approve.

**Status:** planned on 19 December 2026. Project skeleton and CI in place; no crew logic yet.

| Doc | What it covers |
|---|---|
| [docs/PRD.md](docs/PRD.md) | What we are building, and the end state |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the system is structured |
| [docs/TASKS.md](docs/TASKS.md) | Step-by-step checklist to submission |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Why things were built a certain way |
| [AGENTS.md](AGENTS.md) | Rules for AI coding agents working here |

## Set up your machine

You need Git and [nvm](https://github.com/nvm-sh/nvm), on macOS, Linux or WSL.

```sh
git clone https://github.com/ayushks1ngh/nightshift.git
cd nightshift
nvm install            # Node 22, from .nvmrc. Omega needs 22.18 or later.

# Tirion, the coding agent we build with
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh

# Omega, the framework our agents run on
npm i -g @future-agi/omega
```

Then connect a model to each:

```sh
tirion                 # first run asks for a provider
omega login            # stores a key outside this repo
```

Install the project and check it works:

```sh
nvm use                # Node 22 for this shell
npm ci                 # exact dependencies from package-lock.json
npm test               # unit tests with coverage (coverage/lcov.info)
npm run lint           # ESLint and type-check
npm run night -- --target octocat/hello-world
```

Copy `.env.example` to `.env` and fill in the tokens. `.env` is ignored by Git; never commit it.

## Working rules

- Tirion is the main build tool. If you use another AI tool, add it under "Tools used".
- Never commit keys or tokens. Keep them in `.env`, which Git ignores.
- Do not use an employer's code, data or secrets.
- Open a pull request into `main`. SonarQube Cloud Free only checks `main` and pull requests that target it.
- Install Omega packages only from `@future-agi`, never from `@omega`.
- Keep run logs in `runs/` and never edit them by hand.

## Tools used

- **Tirion:** main build tool
- **Omega:** agent runtime
- **SonarQube Cloud:** quality gate
- **Claude Code:** research, planning and repository setup

## License

[MIT](LICENSE)
