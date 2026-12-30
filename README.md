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

## Contributing

Bug reports, fixes and ideas are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## License

Atlas is free and open source under the [GNU AGPL v3.0](LICENSE). There is no paid edition, no licence key and no limit on people.

- **Use it** for anything, including commercially. It costs nothing.
- **Change it and share it.** If people use your changed version over a network, offer them its source.
- **Keep the credit.** The "from SSPART" logo and link stay visible on the sign-in, setup and password pages and on Help & About, phones included, as [NOTICE](NOTICE) sets out. This is the one condition we add. The SSPART and Atlas names and logos are not part of the licence.

Third-party software: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

© 2026 Sspart Enterprise Private Limited
