# How Atlas compares

As of 2026-11-12. Each claim about another product links its public source; where none was found, the
cell says "Not stated publicly". Sources were read on 2026-11-12. Products change: check the source
before you rely on a cell.

| | Atlas | Factory | GitHub Copilot coding agent (with GitHub Actions) | Claude Code on the web |
|---|---|---|---|---|
| **Where the agent runs** | On `atlas-runner`, on a machine you own: a laptop, a build box or a shared server ([install.md §6](install.md#6-connecting-runners); [ADR 0035](../adr/0035-shared-runners.md) for shared runners). The server never runs agents. | "Droid runs across developer laptops, CI runners, VMs, Kubernetes clusters, and sandboxes in your own VPC" [1] | "a cloud sandbox, a GitHub Actions runner" or a remote custom environment [3] | "an isolated, Anthropic-managed VM", or your organization's self-hosted environment when routed there [6] |
| **Who controls the environment** | You: the runner uses the machine's own toolchains, VPN and services, plus an env file whose values never leave it. A project can require tools, and the runner page shows what each machine has ([ADR 0049](../adr/0049-runner-environment.md)). | Not stated publicly | GitHub Actions sessions support "custom compute, network and setup configuration, and self-hosted runners"; cloud sandboxes do not [3] | A cloud environment, "the saved configuration that controls network access, environment variables, and setup scripts" [6] |
| **Where code and data live** | Your on-prem server (one Docker image, your Postgres) and your runners ([install.md](install.md)). | "Code and files stay local unless selected context is sent to a configured model or gateway" [1] | On GitHub: "Copilot only works with repositories hosted on GitHub" [3] | Cloned into the session VM; "your GitHub credentials stay encrypted on Anthropic's servers and never enter a session's VM" [6] |
| **CLIs and models** | Claude Code, Codex ([ADR 0038](../adr/0038-codex-cli-third-dialect.md)), GitHub Copilot and Gemini CLI ([ADR 0047](../adr/0047-gemini-cli-dialect.md)), plus Ollama models through Claude Code, each with your own login. Atlas stores no AI keys. | Droid, its own agent; model list at [2] | "available models depend on your plan and account policies" [3] | Claude Code with Claude models; needs an Anthropic account, not Amazon Bedrock or Google Cloud [6] |
| **Git hosts** | GitHub and GitHub Enterprise Server, GitLab, Bitbucket Cloud and Data Center, and any HTTPS git host for push ([ADR 0042](../adr/0042-git-providers.md)). | GitHub and GitLab [5]; self-managed GitHub Enterprise Server or GitLab "requires the Enterprise plan" [4]; Bitbucket: Not stated publicly | GitHub only; it "cannot work on repositories stored on other code hosting platforms" [3] | GitHub (and GitHub Enterprise Server on Team and Enterprise); another host can be uploaded as a bundle, but "the session can't push results back to that remote" [6] |
| **Trackers** | Jira, Linear ([ADR 0046](../adr/0046-linear-bridge.md)), GitHub Issues ([ADR 0039](../adr/0039-github-issues-bridge.md)) and GitLab Issues ([user guide §12](README.md#12-jira)). | Jira and Linear connectors [5] | Not stated publicly | Not stated publicly |
| **SSO and SCIM** | OIDC and SAML 2.0 ([ADR 0043](../adr/0043-saml-sso.md)), SCIM 2.0 provisioning and deprovisioning ([ADR 0044](../adr/0044-scim-provisioning.md)) ([install.md §4](install.md#4-single-sign-on-oidc)). | Not stated publicly | Not stated publicly | Not stated publicly |
| **Audit streaming** | The audit log streams to a SIEM ([ADR 0045](../adr/0045-audit-log-streaming.md)). | OpenTelemetry metrics export and an Analytics API [1] | GitHub streams audit and Git events to Amazon S3, Azure Blob Storage, Azure Event Hubs, Datadog, Google Cloud Storage and Splunk [7] | Not stated publicly |
| **Cost model** | A server licence per seat; AI usage bills to the CLI logins on each runner ([install.md §5](install.md#5-licence)). | Not stated publicly | "cloud and GitHub Actions compute draw on the same monthly GitHub account allowance, separate from AI credits" [3] | Counts toward the plan's usage limits; "there's no separate charge for the cloud VM" [6] |

The Atlas column describes this release. Runner environment and required tools: [ADR 0049](../adr/0049-runner-environment.md).

## Sources

All read on 2026-11-12.

1. Factory, Enterprise: <https://docs.factory.com/docs/enterprise>
2. Factory, Available Models: <https://docs.factory.com/docs/models>
3. GitHub Docs, About GitHub Copilot coding agent: <https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent>
4. Factory, Self-Managed Source Control: <https://docs.factory.com/enterprise/self-managed-scm>
5. Factory, Connectors: <https://docs.factory.com/harness/connectors>
6. Claude Code Docs, Use Claude Code in the cloud: <https://code.claude.com/docs/en/claude-code-on-the-web>
7. GitHub Docs, Streaming the audit log for your enterprise: <https://docs.github.com/en/enterprise-cloud@latest/admin/monitoring-activity-in-your-enterprise/reviewing-audit-logs-for-your-enterprise/streaming-the-audit-log-for-your-enterprise>
