#!/bin/sh
set -eu
: "${ATLAS_URL:?set ATLAS_URL to your Atlas server, for example https://atlas.acme.com}"
: "${ATLAS_RUNNER_NAME:?set ATLAS_RUNNER_NAME, for example build-01}"
WORKSPACE="${ATLAS_RUNNER_WORKSPACE:-$HOME/work}"
URL="${ATLAS_URL%/}"
# Fail fast and clearly: Docker's restart policy then retries, with no npm stack trace.
# Download to a file: npm 12 refuses to fetch remote tarballs by default.
TGZ="$(mktemp -d)/atlas-runner.tgz"
if ! curl -fsS --max-time 120 -o "$TGZ" "$URL/runner/atlas-runner.tgz"; then
    echo "atlas-runner: cannot reach $URL/runner/atlas-runner.tgz. Check ATLAS_URL and that the server is up (and in runner mode); the container will retry under its restart policy." >&2
    exit 1
fi
# The runner package comes from the server at every start: restarting after a server upgrade is the runner upgrade.
# The AI CLIs and gh are baked into the image at build time (rebuild the image to update them).
npm i -g --allow-scripts=node-pty,esbuild "$TGZ"
rm -f "$TGZ"
if [ -n "${GH_TOKEN:-}" ]; then gh auth setup-git; fi
if [ ! -f "$HOME/.atlas-runner/$ATLAS_RUNNER_NAME/config.json" ]; then
    atlas-runner configure --url "$ATLAS_URL" --name "$ATLAS_RUNNER_NAME" --workspace "$WORKSPACE"
fi
exec atlas-runner run --name "$ATLAS_RUNNER_NAME"
