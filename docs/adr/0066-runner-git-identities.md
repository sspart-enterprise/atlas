# 0066. Git identities on a runner

**Date:** 2026-12-30
**Status:** Accepted. Raises the runner protocol to 8 (every runner must be reinstalled). Extends 0032 (a runner uses the machine's own logins), 0035 (shared runners) and 0049 (what a runner reports).

## Context

A runner cloned, pushed and opened pull requests with the machine's one git and `gh` login. A person with two GitHub accounts could not work on the second one's repos, and work could not be done as a GitHub App bot, so an agent's commits looked hand-made. The server has a bot credential, but ADR 0032 keeps it there: the server never sends its token to a runner.

## Decision

- **Identities live on the runner.** An identity is a GitHub App bot (the folder with its `app-config.json` and one `.pem`) or one of the machine's `gh` logins. The runner's `config.json` stores the name and the folder path or login, never a key or token. They are added by the `configure` questions, by `--bot` / `--gh`, or later with `atlas-runner identity add | list | remove`, and each is checked against GitHub first.
- **The server knows names and types only** (`capabilities.git_identities`).
- **Each person chooses per project,** with a default for the rest (`user_git_identities`). A choice belongs to that person. The machine's own login can be chosen over a default. An agent's run token cannot change it.
- **Whose choice applies:** the runner's owner's. On a shared runner, that of the person whose run it is.
- **A job carries the name** on each GitHub repo (`IRunnerRepo.identity`). The runner turns it into environment variables for that job only (`git-identity.ts`): a git credential helper per repo owner with the machine's helpers for github.com switched off, author and committer, ssh remotes rewritten to https, and `GH_TOKEN` for `gh`.
- **A bot's token** is minted on the runner per job, limited to the job's repos, lasts one hour and is masked in everything the runner reports.
- **It never falls back.** A missing folder, login or installation fails the job with `Git identity "<name>" cannot be used: <why>`. Removing a checkout is exempt: it touches no remote.
- **Dispatch waits** with `no runner with git identity <name>` until a runner has it. A chosen identity replaces the `gh` login check, but `gh` must be installed.
- **With nothing chosen, nothing changes.**

## Consequences

- An AI CLI gets git access as the identity but no `GH_TOKEN`: Copilot signs in with that variable. A `gh` command typed by an agent or in a terminal therefore uses the machine's own login.
- A job that pushes more than an hour after it started (a long terminal session's own `git push`) gets a 401. Atlas's own push and pull request are separate jobs with their own token.
- A bot's token reaches only the job's repos, so a build that fetches another private repo over git needs that repo in the Task.
- Agents run as the runner's OS user and could read a bot's key file, as they could already read its `gh` logins.
- On a shared runner anyone allowed to run work there can name any of its identities, which is what ADR 0035 already accepts for that machine's logins.
- github.com only. GitHub Enterprise Server, GitLab and Bitbucket repos keep the machine's login (a GitHub Enterprise Server repo with an identity chosen fails instead).
- Pasted tokens are not an identity type.
