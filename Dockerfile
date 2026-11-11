# Atlas Enterprise server image: the API serves the built web
# bundle on one origin. TLS terminates at the customer's ingress / load
# balancer. Required at run time: DATABASE_URL, ATLAS_PUBLIC_URL,
# ATLAS_MASTER_KEY. Migrations run at container start. On-prem kit:
# deploy/docker-compose.yml, guide: docs/guide/install.md.

FROM node:22-bookworm-slim AS build
# node-pty compiles from source when no prebuild matches the platform.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.5.1
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm -F @atlas/web exec vite build
# Keep only what the server runs: the API's production dependencies (with
# @atlas/shared and @atlas/mcp). The web is served from packages/web/dist and
# the runner tarball is built from packages/runner sources, so neither needs
# its node_modules. This cut the image from ~1.24 GB.
RUN rm -rf node_modules packages/*/node_modules \
    && CI=true pnpm install --prod --frozen-lockfile --offline --filter "@atlas/api..."

FROM node:22-bookworm-slim
# git: the server's own clones (repos without a remote, agent-test samples,
# ATLAS_EXECUTION=local). tar: builds GET /runner/atlas-runner.tgz.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Not root: the server runs agent CLIs, git and terminals that execute
# model-directed commands. Mount the workspace folder writable by uid 1000.
COPY --from=build --chown=node:node /app /app
# The kit mounts a named volume here; a fresh volume takes this directory's
# owner, so without it the volume is root-owned and the server cannot write.
RUN mkdir -p /home/node/.atlas && chown node:node /home/node/.atlas
USER node
# Shown on the About page (GET /api/about); empty when the build passes none.
ARG ATLAS_BUILD_SHA=""
ARG ATLAS_BUILD_DATE=""
ENV ATLAS_BUILD_SHA=$ATLAS_BUILD_SHA \
    ATLAS_BUILD_DATE=$ATLAS_BUILD_DATE
ENV NODE_ENV=production \
    ATLAS_BIND_HOST=0.0.0.0 \
    API_PORT=8080
EXPOSE 8080
WORKDIR /app/packages/api
# node is exec'd directly, not through `pnpm start`: pnpm (and the tsx CLI)
# sit between docker and node and kill it on SIGTERM, so the server's
# graceful shutdown never ran and `docker stop` exited 1.
CMD ["sh", "-c", "node --import tsx src/db/run-migrations.ts latest && exec node --import tsx src/main.ts"]
