# Atlas

<a href="https://sspart-enterprise.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sspart-dark.svg">
    <img src="docs/assets/sspart-light.svg" alt="By SSPART" height="40">
  </picture>
</a>

AI coding agents that run on machines you control.

- **Your machines:** Tasks run on `atlas-runner` on your laptop, a build box or a shared server, with
  the toolchains, SDKs, VPN and local services that machine already has.
- **Your CLIs and logins:** Claude Code, Codex, Copilot, Gemini and OpenCode, signed in the way you already sign
  in. Atlas stores no AI keys.
- **Your network:** the server runs on-prem from one Docker image. Code and secrets stay inside.
- **Your process:** workflows and reviewers, one PR per Task on GitHub, GitLab, Bitbucket or any git
  host, SSO with SAML or OIDC, SCIM, an audit log streamed to your SIEM, and budgets.

**Why local runners.** Real development needs machine setup: toolchains, SDKs, a VPN, licensed tools,
local services. A shared cloud environment cannot change that safely for every team on it. A runner
you own can: it already has the setup, and its machine-only values (a proxy, `JAVA_HOME`, an internal
registry token) stay in its own env file and never reach the server.

- **[Try it in 5 minutes](docs/guide/trial.md)**: one command, a demo project, simulated agents.
- **[Evaluate in 15 minutes](docs/guide/install.md#evaluate-in-15-minutes)**: the trial, a real
  runner, then your first PR.
- **[How Atlas compares](docs/guide/comparison.md)**
- **[Install for a team](docs/guide/install.md)**
- **[Develop Atlas](docs/guide/development.md)**

---

## License

Atlas is commercial software from Sspart Enterprise Private Limited. See [LICENSE](LICENSE); licensing enquiries go to sspart.org@gmail.com.

The free edition, **Atlas Open** (one agent per Task, no workflows), is open source under the AGPL-3.0 at [sspartorg/atlas-open](https://github.com/sspartorg/atlas-open).
