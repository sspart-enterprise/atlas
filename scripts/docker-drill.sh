#!/usr/bin/env bash
# On-prem lifecycle drill (spec §10, docs/guide/install.md): clean install,
# upgrade over the same volumes, backup → destroy → restore, restart
# resilience, container hygiene, two replicas behind Caddy (deploy/docker-compose.ha.yml),
# the trial stack (deploy/docker-compose.trial.yml) and the shared-runner image (deploy/runner).
# Everything it creates is named atlas-drill* and is removed on exit
# (DRILL_KEEP=1 keeps the last stack for poking).
#
#   scripts/docker-drill.sh                 # build both images, run every step
#   DRILL_SKIP_BUILD=1 scripts/docker-drill.sh install   # one step, prebuilt images
#
# Env: DRILL_PORT (18090), DRILL_HA_PORT (18092), DRILL_TRIAL_PORT (18091), DRILL_NEW_REF (HEAD), DRILL_OLD_REF (a75d720, the
# P3 commit: migrations 001-003, so the upgrade applies 004/005),
# DRILL_LICENSE_PEM (~/.atlas-license-dev/license-dev-private.pem; the licence
# check is skipped without it). Images build from `git archive <ref>`, so the
# working tree (and its uncommitted changes) is never used or touched.
# Works in Git Bash; needs docker, curl, openssl.
set -u

REPO=$(cd "$(dirname "$0")/.." && pwd)
PORT=${DRILL_PORT:-18090}
TPORT=${DRILL_TRIAL_PORT:-18091}
HAPORT=${DRILL_HA_PORT:-18092}
NEW_REF=${DRILL_NEW_REF:-HEAD}
OLD_REF=${DRILL_OLD_REF:-a75d720}
PEM=${DRILL_LICENSE_PEM:-$HOME/.atlas-license-dev/license-dev-private.pem}
PROJECT=atlas-drill
NEW_IMAGE=atlas-drill:new
OLD_IMAGE=atlas-drill:old
BASE=http://localhost:$PORT
# Windows docker needs C:/ paths; MSYS_NO_PATHCONV (for in-container paths) stops Git Bash converting them.
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
# Native path: Windows curl/docker get it too.
WORK=$(native "$(mktemp -d "${TMPDIR:-/tmp}/atlas-drill.XXXXXX")")
ENVF=$WORK/drill.env
FAILS=0
export MSYS_NO_PATHCONV=1

pass() { printf '  PASS  %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAILS=$((FAILS + 1)); }
# check <description> <expected> <actual>
check() { if [ "$2" = "$3" ]; then pass "$1 ($3)"; else fail "$1: expected $2, got $3 $(head -c 300 "$WORK/body" 2>/dev/null)"; fi; }
step() { printf '\n== %s\n' "$1"; }

# The trial stack: its own project and port, the already-built image, no env file.
tc() { ATLAS_TRIAL_IMAGE=$NEW_IMAGE ATLAS_TRIAL_PORT=$TPORT docker compose -p atlas-drill-trial -f "$(native "$REPO/deploy/docker-compose.trial.yml")" "$@"; }

dc() { ATLAS_IMAGE=$IMAGE docker compose -p "$PROJECT" -f "$(native "$REPO/deploy/docker-compose.yml")" --env-file "$ENVF" "$@"; }

# The two-replica stack: its own project, port and env file, the already-built image.
dc_ha() { ATLAS_IMAGE=$NEW_IMAGE docker compose -p atlas-drill-ha -f "$(native "$REPO/deploy/docker-compose.ha.yml")" --env-file "$WORK/ha.env" "$@"; }

teardown() {
    if [ "${DRILL_KEEP:-0}" = 1 ]; then echo "DRILL_KEEP=1: stack left up ($PROJECT, env $ENVF)"; return; fi
    IMAGE=$NEW_IMAGE dc down -v --remove-orphans >/dev/null 2>&1
    tc down -v --remove-orphans >/dev/null 2>&1
    [ -f "$WORK/ha.env" ] && dc_ha down -v --remove-orphans >/dev/null 2>&1
    rm -rf "$WORK"
}
trap teardown EXIT

# The env file is written, never printed: it holds the master key.
new_env() {
    {
        echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
        echo "ATLAS_MASTER_KEY=$(openssl rand -base64 32)"
        echo "ATLAS_PUBLIC_URL=$BASE"
        echo "ATLAS_HTTP_PORT=$PORT"
    } > "$ENVF"
}

wait_health() { # wait_health <seconds>
    local i=0
    while [ "$i" -lt "$1" ]; do
        [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")" = 200 ] && return 0
        sleep 2; i=$((i + 2))
    done
    return 1
}

# api <method> <path> [json] → prints the status code; body in $WORK/body.
# Build a JSON body in a variable first: bash 3.2 (macOS) keeps the backslashes
# of \" inside "$(…)", which sends invalid JSON.
# Sends the session cookie and a matching Origin like the browser does.
api() {
    local args=(-s -o "$WORK/body" -w '%{http_code}' -X "$1" -H "Origin: $BASE")
    [ -f "$WORK/cookie" ] && args+=(-H "Cookie: $(cat "$WORK/cookie")")
    [ $# -ge 3 ] && args+=(-H 'Content-Type: application/json' --data "$3")
    curl "${args[@]}" "$BASE$2"
}
body() { cat "$WORK/body"; }
json_field() { grep -o "\"$1\":\"[^\"]*\"" "$WORK/body" | head -n1 | cut -d'"' -f4; }

save_cookie() { # from the headers file written by curl -D
    tr -d '\r' < "$WORK/headers" | sed -n 's/^[Ss]et-[Cc]ookie: \(atlas_session=[^;]*\).*/\1/p' | head -n1 > "$WORK/cookie"
}

ADMIN_EMAIL=admin@drill.example
ADMIN_PASS=drill-password-1234

setup_admin() {
    rm -f "$WORK/cookie"
    local tok
    tok=$(${DC_LOGS:-dc logs atlas} 2>/dev/null | sed -n 's/.*setup token: \([A-Za-z0-9_-]*\).*/\1/p' | tail -n1)
    if [ -n "$tok" ]; then pass "setup token printed to the log (${#tok} chars)"; else fail "no setup token in the log"; return; fi
    check "setup status needs_setup" 200 "$(api GET /api/setup/status)"
    grep -q '"needs_setup":true' "$WORK/body" && pass "needs_setup true" || fail "needs_setup not true: $(body)"
    local code
    code=$(curl -s -D "$WORK/headers" -o "$WORK/body" -w '%{http_code}' -X POST "$BASE/api/setup" \
        -H "Origin: $BASE" -H 'Content-Type: application/json' \
        --data "{\"setup_token\":\"$tok\",\"admin\":{\"email\":\"$ADMIN_EMAIL\",\"display_name\":\"Drill Admin\",\"password\":\"$ADMIN_PASS\"},\"org_name\":\"Drill Org\",\"scheduling_timezone\":\"UTC\"}")
    check "POST /api/setup creates the admin" 201 "$code"
    json="{\"setup_token\":\"$tok\",\"admin\":{\"email\":\"x@drill.example\",\"display_name\":\"X\",\"password\":\"$ADMIN_PASS\"},\"org_name\":\"X\",\"scheduling_timezone\":\"UTC\"}"
    check "setup replay refused" 409 "$(api POST /api/setup "$json")"
}

login() {
    rm -f "$WORK/cookie"
    local code
    code=$(curl -s -D "$WORK/headers" -o "$WORK/body" -w '%{http_code}' -X POST "$BASE/api/auth/login" \
        -H "Origin: $BASE" -H 'Content-Type: application/json' \
        --data "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}")
    check "login" 200 "$code"
    save_cookie
    [ -s "$WORK/cookie" ] && pass "session cookie issued" || fail "no session cookie"
}

# Creates a project, a task and an org shared secret; remembers their ids.
populate() { # populate <prefix>
    json="{\"name\":\"Drill $1\",\"issue_key_prefix\":\"$1\"}"
    check "create project" 201 "$(api POST /api/projects "$json")"
    PROJECT_ID=$(json_field id)
    # A Task needs a repo, and adding one through the API validates a real
    # GitHub credential; the drill seeds the row instead.
    ${DC:-dc} exec -T postgres psql -q -U atlas -d atlas -c "insert into project_repos (id, project_id, name, git_url, git_path) values ('repo-$1', '$PROJECT_ID', 'drill', 'https://github.com/example/drill.git', '/home/node/.atlas/drill')" >/dev/null
    json="{\"project_id\":\"$PROJECT_ID\",\"title\":\"Drill task $1\"}"
    check "create task" 201 "$(api POST /api/tasks "$json")"
    TASK_ID=$(json_field id)
    check "store shared secret" 200 "$(api PUT /api/environment-secrets '{"vars":[{"key":"DRILL_SECRET","value":"drill-plaintext-42"}]}')"
}

# The data populate() wrote is still there and the secret still decrypts.
verify_data() { # verify_data <prefix>
    check "session still valid (/api/auth/me)" 200 "$(api GET /api/auth/me)"
    check "project survives" 200 "$(api GET "/api/projects/$PROJECT_ID")"
    check "task survives" 200 "$(api GET "/api/tasks/$TASK_ID")"
    grep -q "Drill task $1" "$WORK/body" && pass "task title intact" || fail "task title missing: $(body | head -c 200)"
    check "shared secret reveal" 200 "$(api GET /api/environment-secrets/DRILL_SECRET/value)"
    grep -q '"value":"drill-plaintext-42"' "$WORK/body" && pass "secret decrypts with the master key" || fail "secret did not decrypt: $(body | head -c 200)"
}

up_fresh() { # up_fresh <image>
    IMAGE=$1
    dc up -d >/dev/null 2>&1 || { fail "compose up ($1)"; dc logs atlas | tail -n 30; return 1; }
    if wait_health 180; then pass "health 200 on $1"; else fail "health never 200 on $1"; dc logs atlas | tail -n 40; return 1; fi
}

build() {
    [ "${DRILL_SKIP_BUILD:-0}" = 1 ] && return
    step "build $NEW_IMAGE ($NEW_REF) and $OLD_IMAGE ($OLD_REF)"
    (cd "$REPO" && git archive "$NEW_REF" | docker build -q --build-arg ATLAS_BUILD_SHA="$(git rev-parse --short "$NEW_REF")" --build-arg ATLAS_BUILD_DATE="$(date -u +%FT%TZ)" -t "$NEW_IMAGE" -) >/dev/null || { fail "build $NEW_REF"; exit 1; }
    (cd "$REPO" && git archive "$OLD_REF" | docker build -q -t "$OLD_IMAGE" -) >/dev/null || { fail "build $OLD_REF"; exit 1; }
    pass "images built"
}

drill_install() {
    step "1. clean install ($NEW_IMAGE)"
    new_env
    IMAGE=$NEW_IMAGE dc down -v >/dev/null 2>&1
    up_fresh "$NEW_IMAGE" || return
    setup_admin
    login
    populate DRL
    verify_data DRL
    if [ -f "$PEM" ]; then
        local lic
        lic=$(docker run -i --rm --entrypoint sh "$NEW_IMAGE" -c \
            'cat > /tmp/k.pem && cd /app/packages/api && node_modules/.bin/tsx src/scripts/sign-dev-license.ts /tmp/k.pem 5 30 offline' < "$PEM" | tail -n1)
        json="{\"license\":\"$lic\"}"
        check "upload licence" 200 "$(api PUT /api/admin/license "$json")"
        grep -q '"seats":5' "$WORK/body" && pass "licence active with 5 seats" || fail "licence status: $(body | head -c 300)"
    else
        echo "  SKIP  licence upload (no $PEM)"
    fi
    local code ctype
    code=$(curl -s -o "$WORK/runner.tgz" -w '%{http_code} %{content_type}' "$BASE/runner/atlas-runner.tgz")
    check "GET /runner/atlas-runner.tgz" "200 application/gzip" "$code"
    tar -tzf - < "$WORK/runner.tgz" 2>/dev/null | grep -q 'package/package.json' && pass "runner tgz is a valid npm package" || fail "runner tgz unreadable"
    # Unauthenticated reads and cross-origin writes.
    for path in /api/projects /api/tasks /api/auth/me /api/environment-secrets /api/admin/users /runner/other; do
        ctype=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$path")
        check "no session → 401 $path" 401 "$ctype"
    done
    ctype=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Cookie: $(cat "$WORK/cookie")" \
        -H 'Origin: https://evil.example' -H 'Content-Type: application/json' \
        --data '{"name":"Evil","issue_key_prefix":"EVL"}' "$BASE/api/projects")
    check "session + foreign Origin write → 403" 403 "$ctype"
    ctype=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "Cookie: $(cat "$WORK/cookie")" \
        -H 'Content-Type: application/json' --data '{"name":"Evil","issue_key_prefix":"EVL"}' "$BASE/api/projects")
    check "session + no Origin write → 403" 403 "$ctype"
    ctype=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' \
        -H 'Content-Type: application/json' --data "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}" "$BASE/api/auth/login")
    check "login from a foreign Origin → 403" 403 "$ctype"
    check "web app served at /" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")"
}

drill_upgrade() {
    step "2. upgrade $OLD_IMAGE → $NEW_IMAGE over the same volumes"
    new_env
    IMAGE=$NEW_IMAGE dc down -v >/dev/null 2>&1
    up_fresh "$OLD_IMAGE" || return
    local before after
    before=$(dc exec -T postgres psql -U atlas -d atlas -tAc 'select count(*) from _knex_migrations')
    setup_admin
    login
    populate UPG
    IMAGE=$NEW_IMAGE
    dc up -d >/dev/null 2>&1
    if wait_health 180; then pass "health 200 after the swap"; else fail "unhealthy after the swap"; dc logs atlas | tail -n 40; return; fi
    check "atlas runs $NEW_IMAGE" "$NEW_IMAGE" "$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q atlas)")"
    after=$(dc exec -T postgres psql -U atlas -d atlas -tAc 'select count(*) from _knex_migrations')
    [ "$after" -gt "$before" ] && pass "migrations applied ($before → $after)" || fail "migrations: $before → $after"
    verify_data UPG
    json="{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASS\"}"
    check "login still works after the upgrade" 200 "$(api POST /api/auth/login "$json")"
}

drill_backup() {
    step "3. backup → destroy → restore (docs/guide/install.md §8)"
    # Assumes drill_upgrade's populated stack is up (PROJECT_ID, TASK_ID, cookie).
    IMAGE=$NEW_IMAGE
    dc exec -T postgres pg_dump -U atlas -Fc atlas > "$WORK/atlas.dump"
    [ -s "$WORK/atlas.dump" ] && pass "pg_dump written ($(wc -c < "$WORK/atlas.dump") bytes)" || { fail "pg_dump empty"; return; }
    cp "$ENVF" "$WORK/env.backup"
    dc down -v >/dev/null 2>&1
    check "volumes destroyed" 0 "$(docker volume ls -q --filter "name=${PROJECT}_" | wc -l | tr -d ' ')"
    cp "$WORK/env.backup" "$ENVF"
    # The guide's restore: fresh stack, stop atlas, pg_restore, start atlas.
    up_fresh "$NEW_IMAGE" || return
    dc stop atlas >/dev/null 2>&1
    dc exec -T postgres pg_restore -U atlas -d atlas --clean --if-exists < "$WORK/atlas.dump" > "$WORK/restore.log" 2>&1
    check "pg_restore exit" 0 "$?"
    dc start atlas >/dev/null 2>&1
    wait_health 180 && pass "health 200 after restore" || { fail "unhealthy after restore"; dc logs atlas | tail -n 40; }
    check "setup closed after restore" 200 "$(api GET /api/setup/status)"
    grep -q '"needs_setup":false' "$WORK/body" && pass "needs_setup false" || fail "needs_setup: $(body)"
    verify_data UPG
}

drill_restart() {
    step "4. restart resilience"
    IMAGE=$NEW_IMAGE
    dc restart >/dev/null 2>&1
    wait_health 180 && pass "health back after compose restart" || fail "unhealthy after compose restart"
    check "session valid after compose restart" 200 "$(api GET /api/auth/me)"
    dc restart postgres >/dev/null 2>&1
    local i=0 code=000
    while [ "$i" -lt 60 ]; do
        code=$(api GET "/api/projects/$PROJECT_ID"); [ "$code" = 200 ] && break
        sleep 2; i=$((i + 2))
    done
    check "API serves DB reads again after a postgres restart" 200 "$code"
    check "health after postgres restart" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/health")"
    check "session valid after postgres restart" 200 "$(api GET /api/auth/me)"
    json="{\"project_id\":\"$PROJECT_ID\",\"title\":\"after pg restart\"}"
    check "writes work after postgres restart" 201 "$(api POST /api/tasks "$json")"
    check "atlas container was not restarted by postgres" 0 "$(docker inspect -f '{{.RestartCount}}' "$(dc ps -q atlas)")"
}

drill_hygiene() {
    step "6. container hygiene"
    IMAGE=$NEW_IMAGE
    local cid; cid=$(dc ps -q atlas)
    check "runs as uid 1000 (node)" 1000 "$(dc exec -T atlas id -u)"
    check "image USER" node "$(docker inspect -f '{{.Config.User}}' "$NEW_IMAGE")"
    if docker history --no-trunc "$NEW_IMAGE" | grep -qiE 'MASTER_KEY=|POSTGRES_PASSWORD=|PRIVATE KEY'; then
        fail "secret-looking value in image history"
    else pass "no secrets in image history"; fi
    if docker inspect -f '{{json .Config.Env}}' "$NEW_IMAGE" | grep -qiE 'KEY=|PASSWORD=|SECRET='; then
        fail "secret-looking env baked into the image"
    else pass "no secret env baked into the image"; fi
    if docker run --rm --entrypoint sh "$NEW_IMAGE" -c 'ls -a /app; ls /app/packages/*' | grep -qE '(^|/)\.env$|\.pem$'; then
        fail ".env or .pem file inside the image"
    else pass "no .env / .pem files in the image"; fi
    echo "  INFO  image size $(docker image ls --format '{{.Size}}' "$NEW_IMAGE") on disk"
    # The healthcheck runs every 10s, so right after the restart step it can still read "starting".
    local i; for i in $(seq 1 30); do docker inspect -f '{{.State.Health.Status}}' "$cid" | grep -q starting || break; sleep 2; done
    docker inspect -f '{{.State.Health.Status}}' "$cid" | grep -q healthy && pass "compose healthcheck reports healthy" || fail "healthcheck: $(docker inspect -f '{{.State.Health.Status}}' "$cid")"
    local t0 t1
    t0=$(date +%s); docker stop -t 30 "$cid" >/dev/null; t1=$(date +%s)
    check "SIGTERM exit code" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$cid")"
    [ $((t1 - t0)) -lt 10 ] && pass "stopped in $((t1 - t0))s (graceful, not killed)" || fail "stop took $((t1 - t0))s"
    docker logs "$cid" 2>&1 | grep -q 'SIGTERM received' && pass "server logged its SIGTERM shutdown" || fail "no SIGTERM shutdown log line"
}

# ready_replica → the replica id GET /api/ready answered with, or "" when it was not 200.
ready_replica() { [ "$(api GET /api/ready)" = 200 ] && json_field replica; }
# distinct_replicas <n> → how many replicas answered n requests through the balancer.
distinct_replicas() { local i; for i in $(seq 1 "$1"); do ready_replica; echo; done | grep -v '^$' | sort -u | wc -l | tr -d ' '; }
wait_ha_healthy() { # wait_ha_healthy <service>... : every container's healthcheck says healthy (180 s)
    local i=0 s ok
    while [ "$i" -lt 180 ]; do
        ok=1; for s in "$@"; do docker inspect -f '{{.State.Health.Status}}' "$(dc_ha ps -q "$s")" 2>/dev/null | grep -q '^healthy$' || ok=0; done
        [ "$ok" = 1 ] && return 0
        sleep 2; i=$((i + 2))
    done
    return 1
}

drill_replicas() {
    step "5. two replicas behind Caddy (deploy/docker-compose.ha.yml, port $HAPORT)"
    # Dynamic scope: new_env, api, setup_admin and populate see these.
    local BASE=http://localhost:$HAPORT PORT=$HAPORT ENVF=$WORK/ha.env DC=dc_ha DC_LOGS="dc_ha logs atlas-1 atlas-2"
    local i code t0 t1 poller
    rm -f "$WORK/cookie"
    new_env
    dc_ha down -v --remove-orphans >/dev/null 2>&1
    dc_ha up -d >/dev/null 2>&1 || { fail "ha compose up"; dc_ha logs | tail -n 40; return; }
    i=0; code=000
    while [ "$i" -lt 180 ]; do
        code=$(api GET /api/ready); [ "$code" = 200 ] && break
        sleep 2; i=$((i + 2))
    done
    check "GET /api/ready through Caddy" 200 "$code"
    [ "$code" = 200 ] || { dc_ha logs | tail -n 60; return; }
    wait_ha_healthy atlas-1 atlas-2 && pass "both replicas healthy" || fail "replicas not both healthy"
    sleep 3 # one Caddy health interval past the second replica turning ready
    check "distinct replicas over 20 requests" 2 "$(distinct_replicas 20)"
    check "distinct setup tokens across both logs" 1 "$(dc_ha logs atlas-1 atlas-2 2>/dev/null | sed -n 's/.*setup token: \([A-Za-z0-9_-]*\).*/\1/p' | sort -u | wc -l | tr -d ' ')"
    setup_admin
    login
    populate HAR
    docker kill "$(dc_ha ps -q atlas-1)" >/dev/null
    t0=$(date +%s); code=000
    while [ $(($(date +%s) - t0)) -lt 15 ]; do
        code=$(api GET /api/ready); [ "$code" = 200 ] && break
        sleep 0.5
    done
    check "GET /api/ready within 15 s of killing atlas-1" 200 "$code"
    check "same session after the kill (/api/auth/me)" 200 "$(api GET /api/auth/me)"
    json="{\"project_id\":\"$PROJECT_ID\",\"title\":\"after a replica died\"}"
    check "POST /api/tasks after the kill" 201 "$(api POST /api/tasks "$json")"
    sleep 45
    check "dead replica's row claimed (api_replicas rows)" 1 "$(dc_ha exec -T postgres psql -U atlas -d atlas -tAc 'select count(*) from api_replicas' | tr -d ' \r')"
    dc_ha start atlas-1 >/dev/null 2>&1
    wait_ha_healthy atlas-1 && pass "atlas-1 healthy again" || fail "atlas-1 not healthy after start"
    sleep 3
    check "distinct replicas over 20 requests after the restart" 2 "$(distinct_replicas 20)"
    : > "$WORK/codes"
    # A background poller (this script's own child) records every status while atlas-2 stops.
    ( while :; do api GET "/api/projects/$PROJECT_ID" >> "$WORK/codes"; echo >> "$WORK/codes"; sleep 0.2; done ) &
    poller=$!
    sleep 2
    t0=$(date +%s); dc_ha stop atlas-2 >/dev/null 2>&1; t1=$(date +%s)
    sleep 3
    kill "$poller" 2>/dev/null; wait "$poller" 2>/dev/null
    echo "  INFO  $(grep -c . "$WORK/codes") requests polled across the stop"
    check "non-200 responses while atlas-2 stopped" 0 "$(grep -v '^200$' "$WORK/codes" | grep -c .)"
    [ $((t1 - t0)) -lt 20 ] && pass "atlas-2 stopped in $((t1 - t0))s" || fail "stopping atlas-2 took $((t1 - t0))s"
    dc_ha down -v --remove-orphans >/dev/null 2>&1
    rm -f "$WORK/cookie"
}

# jget <js expression over `b`, the last JSON body>: node in the trial
# container parses it, so the host needs no jq.
jget() { tc exec -T atlas node -e "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{const b=JSON.parse(s);console.log($1)})" < "$WORK/body"; }

drill_trial() {
    step "7. trial stack (deploy/docker-compose.trial.yml, port $TPORT)"
    # Dynamic scope: api, login and wait_health see these.
    local BASE=http://localhost:$TPORT ADMIN_EMAIL=trial@drill.example
    local t0 tok code pid hash1 hash2 i status
    rm -f "$WORK/cookie"
    tc down -v >/dev/null 2>&1
    t0=$(date +%s)
    tc up -d >/dev/null 2>&1 || { fail "trial compose up"; tc logs atlas | tail -n 30; return; }
    if wait_health 180; then pass "trial health 200"; else fail "trial health never 200"; tc logs atlas | tail -n 40; return; fi
    tok=$(tc logs atlas 2>/dev/null | sed -n "s|.*\[trial\] Open http://localhost:$TPORT/setup#token=\([A-Za-z0-9_-]*\).*|\1|p" | tail -n1)
    if [ -n "$tok" ]; then pass "[trial] Open link in the log (ready after $(($(date +%s) - t0))s)"; else fail "no [trial] Open link in the log"; return; fi
    check "atlas published on loopback only" "127.0.0.1:$TPORT" "$(docker port "$(tc ps -q atlas)" 8080)"
    check "postgres publishes nothing" "" "$(docker port "$(tc ps -q postgres)")"
    json="{\"setup_token\":\"$tok\",\"admin\":{\"email\":\"$ADMIN_EMAIL\",\"display_name\":\"Trial\",\"password\":\"$ADMIN_PASS\"},\"org_name\":\"Trial\",\"scheduling_timezone\":\"UTC\"}"
    code=$(curl -s -D "$WORK/headers" -o "$WORK/body" -w '%{http_code}' -X POST "$BASE/api/setup" \
        -H "Origin: $BASE" -H 'Content-Type: application/json' --data "$json")
    check "POST /api/setup with the logged token" 201 "$code"
    save_cookie
    check "GET /api/settings" 200 "$(api GET /api/settings)"
    grep -q '"trial":true' "$WORK/body" && grep -q '"ai_enabled":false' "$WORK/body" \
        && pass "settings: trial true, ai_enabled false" || fail "settings: $(body | head -c 300)"
    check "GET /api/projects" 200 "$(api GET /api/projects)"
    grep -q 'Trial project' "$WORK/body" && pass "Trial project seeded" || fail "no Trial project: $(body | head -c 300)"
    pid=$(jget 'b.find(p=>p.name==="Trial project")?.id')
    # The seed's Quick change has no pull request step, so the Task ends Done (not In review).
    i=0; status=
    while [ "$i" -lt 120 ]; do
        api GET "/api/tasks?project_id=$pid" >/dev/null
        status=$(jget 'b.find(t=>t.title==="Add a subtract function")?.status')
        [ "$status" = done ] && break
        sleep 3; i=$((i + 3))
    done
    check "TRY-1 reaches done" done "$status"
    echo "  INFO  up -d to TRY-1 done: $(($(date +%s) - t0))s"
    check "GET /api/run?status=completed" 200 "$(api GET '/api/run?status=completed')"
    [ "$(jget 'b.length')" -ge 2 ] && pass "$(jget 'b.length') completed runs" || fail "completed runs: $(jget 'b.length')"
    check "no agent CLI or gh in the image" "" "$(tc exec -T atlas sh -c 'command -v claude; command -v copilot; command -v gh; true')"
    check "master key file mode" 600 "$(tc exec -T atlas stat -c %a /home/node/.atlas/trial-master-key)"
    hash1=$(tc exec -T atlas cat /home/node/.atlas/trial-master-key | openssl dgst -sha256)
    tc down >/dev/null 2>&1
    tc up -d >/dev/null 2>&1
    wait_health 120 && pass "health 200 after down + up" || { fail "unhealthy after down + up"; tc logs atlas | tail -n 40; return; }
    hash2=$(tc exec -T atlas cat /home/node/.atlas/trial-master-key | openssl dgst -sha256)
    check "master key survives down + up" "$hash1" "$hash2"
    login
    check "GET /api/projects after down + up" 200 "$(api GET /api/projects)"
    check "still one project" 1 "$(jget 'b.length')"
    code=$(docker run --rm -e ATLAS_TRIAL=true -e ATLAS_AI_ENABLED=true -e ATLAS_EXECUTION=local \
        -e ATLAS_PUBLIC_URL=http://localhost:1 -e ATLAS_MASTER_KEY="$(openssl rand -base64 32)" \
        -e DATABASE_URL=postgres://x@127.0.0.1:1/x "$NEW_IMAGE" node --import tsx src/main.ts > "$WORK/body" 2>&1; echo $?)
    [ "$code" != 0 ] && pass "ATLAS_TRIAL with real AI exits $code" || fail "ATLAS_TRIAL with real AI booted"
    grep -q 'ATLAS_TRIAL=true is a throwaway demo mode' "$WORK/body" && pass "boot refusal names the trial" || fail "refusal text: $(body | head -c 300)"
    rm -f "$WORK/cookie"
}

# The shared-runner image (deploy/runner/Dockerfile) from `git archive <ref>:deploy/runner`:
# every CLI its AI_CLI_PACKAGES pins, and glab at its GLAB_VERSION, answers --version at the pinned version; gh answers too.
drill_runner() {
    step "runner image (deploy/runner, $NEW_REF)"
    local img=atlas-drill-runner:new pkgs pkg bin ver out
    (cd "$REPO" && git archive "$NEW_REF:deploy/runner" | docker build -q -t "$img" -) >/dev/null || { fail "build deploy/runner"; return; }
    pass "runner image built"
    pkgs=$(cd "$REPO" && git show "$NEW_REF:deploy/runner/Dockerfile" | sed -n 's/^ARG AI_CLI_PACKAGES="\(.*\)"$/\1/p')
    [ -n "$pkgs" ] || { fail "no AI_CLI_PACKAGES in deploy/runner/Dockerfile"; return; }
    for pkg in $pkgs; do
        ver=${pkg##*@}
        case "$pkg" in
            @anthropic-ai/claude-code@*) bin=claude ;;
            @openai/codex@*) bin=codex ;;
            @google/gemini-cli@*) bin=gemini ;;
            opencode-ai@*) bin=opencode ;;
            @github/copilot@*) bin=copilot ;;
            *) fail "unknown CLI package $pkg"; continue ;;
        esac
        out=$(docker run --rm --entrypoint "$bin" "$img" --version 2>&1)
        case "$out" in *"$ver"*) pass "$bin --version ($out)" ;; *) fail "$bin --version: expected $ver, got $(printf '%s' "$out" | head -c 200)" ;; esac
    done
    out=$(docker run --rm --entrypoint gh "$img" --version 2>&1 | head -n1)
    case "$out" in "gh version "*) pass "gh --version ($out)" ;; *) fail "gh --version: $out" ;; esac
    ver=$(cd "$REPO" && git show "$NEW_REF:deploy/runner/Dockerfile" | sed -n 's/^ARG GLAB_VERSION=\(.*\)$/\1/p')
    [ -n "$ver" ] || { fail "no GLAB_VERSION in deploy/runner/Dockerfile"; return; }
    out=$(docker run --rm --entrypoint glab "$img" --version 2>&1 | head -n1)
    case "$out" in *"$ver"*) pass "glab --version ($out)" ;; *) fail "glab --version: expected $ver, got $(printf '%s' "$out" | head -c 200)" ;; esac
}

# Steps run in order; backup, restart and hygiene work on the stack the
# upgrade step populated. replicas, trial and runner run their own stacks or image. `scripts/docker-drill.sh install` runs one step.
build
for s in ${*:-install upgrade backup restart replicas hygiene trial runner}; do "drill_$s"; done

printf '\n%s\n' "$([ "$FAILS" = 0 ] && echo 'DRILL PASSED' || echo "DRILL FAILED: $FAILS check(s)")"
[ "$FAILS" = 0 ]
