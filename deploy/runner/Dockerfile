# Atlas headless runner image (shared, always-on runners). It holds no Atlas code
# until first start: the entrypoint installs atlas-runner from your server, so
# `docker restart` after a server upgrade is the runner upgrade. git, gh, glab and
# the AI CLIs are baked in at build time; rebuild to update them. Guide:
# docs/guide/install.md, "Shared runners (always-on)".
#   docker build -t atlas-runner deploy/runner

FROM node:22-bookworm-slim
# python3/make/g++: node-pty compiles from source when no prebuild matches.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates curl python3 make g++ \
    && mkdir -p -m 755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*
# glab (GitLab CLI): pinned, checked against the release's checksums.txt. Bump with --build-arg GLAB_VERSION=<x.y.z>.
ARG GLAB_VERSION=1.130.0
RUN deb="glab_${GLAB_VERSION}_linux_$(dpkg --print-architecture).deb" \
    && url="https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads" \
    && cd /tmp \
    && curl -fsSLO "$url/$deb" \
    && curl -fsSLO "$url/checksums.txt" \
    && grep " $deb\$" checksums.txt | sha256sum -c - \
    && apt-get install -y --no-install-recommends "./$deb" \
    && rm -f "$deb" checksums.txt
# As root, into /usr/local: outside the /home/node volume, so a rebuilt image updates them.
# Pinned so builds do not drift; bump with --build-arg AI_CLI_PACKAGES="@anthropic-ai/claude-code@<version> @openai/codex@<version> @google/gemini-cli@<version> opencode-ai@<version>".
# gh comes from GitHub's apt repository unpinned (latest stable at build time).
ARG AI_CLI_PACKAGES="@anthropic-ai/claude-code@2.1.322 @openai/codex@0.167.1 @google/gemini-cli@0.68.0 opencode-ai@1.19.5"
RUN npm i -g $AI_CLI_PACKAGES
USER node
# The runner package lands here, inside the volume, and is refreshed at every start.
ENV NPM_CONFIG_PREFIX=/home/node/.npm-global PATH=/home/node/.npm-global/bin:$PATH
VOLUME /home/node
COPY --chmod=755 entrypoint.sh /usr/local/bin/atlas-runner-entrypoint
ENTRYPOINT ["atlas-runner-entrypoint"]
