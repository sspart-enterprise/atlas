#!/bin/sh
set -eu
: "${ATLAS_URL:?set ATLAS_URL to your Atlas server, for example https://atlas.acme.com}"
: "${ATLAS_RUNNER_NAME:?set ATLAS_RUNNER_NAME, for example build-01}"
WORKSPACE="${ATLAS_RUNNER_WORKSPACE:-$HOME/work}"
URL="${ATLAS_URL%/}"
# Fail fast and clearly: Docker's restart policy then retries, with no npm stack trace.
if ! curl -fsSI --max-time 15 -o /dev/null "$URL/runner/atlas-runner.tgz"; then
    echo "atlas-runner: cannot reach $URL/runner/atlas-runner.tgz. Check ATLAS_URL and that the server is up (and in runner mode); the container will retry under its restart policy." >&2
    exit 1
fi
# The runner package comes from the server at every start: restarting after a server upgrade is the runner upgrade.
# The AI CLIs and gh are baked into the image at build time (rebuild the image to update them).
npm i -g --allow-scripts=node-pty,esbuild "$URL/runner/atlas-runner.tgz"
if [ -n "${GH_TOKEN:-}" ]; then gh auth setup-git; fi
if [ ! -f "$HOME/.atlas-runner/$ATLAS_RUNNER_NAME/config.json" ]; then
    atlas-runner configure --url "$ATLAS_URL" --name "$ATLAS_RUNNER_NAME" --workspace "$WORKSPACE"
fi
exec atlas-runner run --name "$ATLAS_RUNNER_NAME"
