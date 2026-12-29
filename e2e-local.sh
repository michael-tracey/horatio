#!/usr/bin/env bash
# Run the Playwright suite locally against its own database, so test troupes and
# players never land in the one ./start-local.sh uses. The `horatio_e2e`
# database is made afresh in the same Postgres container on every run.
#
#   ./e2e-local.sh                   build the app, then run every test
#   ./e2e-local.sh --no-build        reuse frontend/dist as it is
#   ./e2e-local.sh --parallel        run in a stack of its own, beside other runs
#   ./e2e-local.sh -- --project=phone   pass the rest to `playwright test`
#
# Port: HORATIO_E2E_PORT (default 8766). Needs Docker, uv and Node 22.
#
# --parallel (or HORATIO_E2E_PARALLEL=1) waits for one of HORATIO_E2E_SLOTS
# slots (default 2) to come free, or takes slot HORATIO_E2E_SLOT=N. Slot N runs
# its own Postgres in compose project horatio-e2e-N (compose.e2e.yaml), and the API
# on port 18066+100*N; the stack and its volume are removed when the run ends. The
# API and the browsers are on a network of the run's own, which nothing else on the
# machine can reach or change (#1716). The slot locks are in HORATIO_E2E_LOCK_DIR
# (default $XDG_RUNTIME_DIR/horatio-e2e), shared by every worktree on the machine.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${HORATIO_E2E_PORT:-8766}"
DB=horatio_e2e
DB_PORT=54329
LOG="$ROOT/.local/logs/e2e-api.log"
UPLOADS="$ROOT/.local/e2e-uploads"
HISTORIES="$ROOT/.local/e2e-conversations"
TILES="$ROOT/.local/e2e-map-tiles"

build=true
parallel=false
[[ -n "${HORATIO_E2E_SLOT:-}" || "${HORATIO_E2E_PARALLEL:-}" == 1 ]] && parallel=true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-build) build=false ;;
    --parallel) parallel=true ;;
    --) shift; break ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) break ;;
  esac
  shift
done

say() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }
listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# World maps' fonts, icons and pmtiles program (#1534), fetched once into a folder every
# checkout shares, as start-local.sh does; the tests' tiles come from the repository.
MAP_FILES="${XDG_CACHE_HOME:-$HOME/.cache}/horatio/map-files"
mkdir -p "$MAP_FILES"
flock "$MAP_FILES.lock" sh "$ROOT/deploy/map-files.sh" "$MAP_FILES" >/dev/null \
  || fail "World maps' files couldn't be fetched into $MAP_FILES (deploy/map-files.sh)."

if $parallel; then
  # Build before taking a slot, so a slot is held only while tests can run in it.
  if $build; then
    say "Building the app"
    (cd "$ROOT/frontend" && npm run -s build >/dev/null)
    build=false
  fi

  # Start again on a network of this run's own (#1716). When a container or a Docker
  # network comes or goes anywhere on the machine (another slot's, or the backend
  # tests' Postgres), its addresses change, and Chromium fails the requests it has
  # waiting with ERR_NETWORK_CHANGED. In here nothing changes. The pair of interfaces
  # goes nowhere: with loopback alone, the browser would say it is offline. They get
  # no IPv6 address, which would change a second or two in. What needs the internet is
  # fetched first. The network goes when the last process in it does.
  if [[ -z "${HORATIO_E2E_OWN_NETWORK:-}" ]]; then
    (cd "$ROOT/backend" && unset VIRTUAL_ENV && uv sync -q)
    own_network=(unshare --net --map-current-user --keep-caps sh -c
      'ip link set lo up && ip link add e2e0 type veth peer name e2e1 &&
       ip link set e2e0 addrgenmode none && ip link set e2e1 addrgenmode none &&
       ip addr add 192.0.2.1/24 dev e2e0 && ip link set e2e0 up && ip link set e2e1 up && exec "$@"' sh)
    if "${own_network[@]}" true 2>/dev/null; then
      HORATIO_E2E_OWN_NETWORK=1 exec "${own_network[@]}" "$ROOT/e2e-local.sh" --parallel --no-build -- "$@"
    fi
    say "This machine doesn't allow a network of the run's own (unshare --net), so containers starting or stopping may fail tests with ERR_NETWORK_CHANGED"
  fi

  SLOTS="${HORATIO_E2E_SLOTS:-2}"
  LOCKS="${HORATIO_E2E_LOCK_DIR:-${XDG_RUNTIME_DIR:-/tmp}/horatio-e2e}"
  mkdir -p "$LOCKS"
  [[ "$SLOTS" =~ ^[1-9][0-9]*$ ]] || fail "HORATIO_E2E_SLOTS must be a number from 1."
  # The lock is held on fd 9 until this script exits. A slot whose API port is
  # taken (by a server a killed run left behind, say) is passed over.
  slot=""
  passed=" "
  try_slot() {
    exec 9>"$LOCKS/.e2e-slot-$1.lock"
    if flock -n 9; then
      if ! listening $((18066 + 100 * $1)); then slot=$1; return 0; fi
      [[ "$passed" == *" $1 "* ]] || say "Slot $1's port $((18066 + 100 * $1)) is in use by something else; passing it over"
      passed+="$1 "
    fi
    exec 9>&-
    return 1
  }
  if [[ -n "${HORATIO_E2E_SLOT:-}" ]]; then
    n="$HORATIO_E2E_SLOT"
    [[ "$n" =~ ^[1-9][0-9]*$ ]] && ((n <= SLOTS)) || fail "HORATIO_E2E_SLOT must be a number from 1 to $SLOTS."
    exec 9>"$LOCKS/.e2e-slot-$n.lock"
    flock -n 9 || { say "Waiting for e2e slot $n"; flock 9; }
    slot=$n
    if listening $((18066 + 100 * n)); then fail "Something is already listening on port $((18066 + 100 * n))."; fi
  else
    waited=false
    until [[ -n "$slot" ]]; do
      for n in $(seq 1 "$SLOTS"); do try_slot "$n" && break; done
      [[ -n "$slot" ]] && break
      $waited || say "All the e2e slots ($SLOTS) are busy; waiting for one to come free"
      waited=true
      sleep 5
    done
  fi

  PORT=$((18066 + 100 * slot))
  PROJECT="horatio-e2e-$slot"
  LOG="$ROOT/.local/logs/e2e-api-slot-$slot.log"
  UPLOADS="$ROOT/.local/e2e-uploads-slot-$slot"
  HISTORIES="$ROOT/.local/e2e-conversations-slot-$slot"
  TILES="$ROOT/.local/e2e-map-tiles-slot-$slot"
  # Where Postgres's socket goes; Compose wants a value to remove a stack too.
  export HORATIO_E2E_DB_SOCKET="$LOCKS"
  stack() { docker compose -p "$PROJECT" -f "$ROOT/compose.e2e.yaml" "$@"; }
  remove_stack() {
    stack down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$LOCKS/db-$slot-"* 2>/dev/null || true
  }
  say "Slot $slot: compose project $PROJECT, API on :$PORT"
else
  if listening "$PORT"; then fail "Something is already listening on port $PORT."; fi
fi
mkdir -p "$(dirname "$LOG")"

cd "$ROOT"
if $parallel; then
  # Whatever a killed run left in this slot goes first: the slot is ours now.
  remove_stack
  trap remove_stack EXIT
  # A new folder each run, so an API that a killed run left can't reach this one's database.
  HORATIO_E2E_DB_SOCKET="$(mktemp -d "$LOCKS/db-$slot-XXXXXX")"
  say "Starting Postgres"
  stack up -d db >/dev/null
  # Over TCP, inside the container: during its first start the image runs a server on
  # the socket alone.
  for _ in $(seq 1 60); do
    stack exec -T db pg_isready -h 127.0.0.1 -U horatio -d "$DB" >/dev/null 2>&1 && break
    sleep 1
  done
  stack exec -T db pg_isready -h 127.0.0.1 -U horatio -d "$DB" >/dev/null 2>&1 || fail "Postgres did not start."
else
  say "Starting Postgres"
  docker compose up -d >/dev/null
  for _ in $(seq 1 60); do
    docker compose exec -T db pg_isready -U horatio >/dev/null 2>&1 && break
    sleep 1
  done
  say "Making a fresh $DB database"
  docker compose exec -T db psql -U horatio -d postgres -q \
    -c "drop database if exists $DB with (force)" -c "create database $DB owner horatio" >/dev/null
fi

if $parallel; then
  export HORATIO_DATABASE_URL="postgresql+psycopg://horatio:horatio@/$DB?host=$HORATIO_E2E_DB_SOCKET"
else
  export HORATIO_DATABASE_URL="postgresql+psycopg://horatio:horatio@localhost:$DB_PORT/$DB"
fi
cd "$ROOT/backend"
unset VIRTUAL_ENV
uv run alembic upgrade head >/dev/null 2>&1 || fail "Migrating $DB failed."
uv run python -m horatio.rules >/dev/null 2>&1 || fail "Loading rules into $DB failed."

cd "$ROOT/frontend"
if $build; then
  say "Building the app"
  npm run -s build >/dev/null
fi

say "Starting the API on :$PORT"
cd "$ROOT/backend"
# No connectors, whatever backend/.env sets up for development: the suite
# expects Discord and email to be unavailable, and sends nothing outside.
# Pictures go in a fresh directory of their own, like the database. No limits on
# sign-ins and sign-ups (horatio.auth.attempts): every test signs up from here.
# Keep-alive: Playwright's request contexts keep idle connections open with no
# timeout of their own, so with uvicorn's 5 s one, a call made just as the server
# drops the connection fails with ECONNRESET. 300 s outlasts the longest test.
# The custodian isn't held to two-step sign-in: tests make custodians partway through,
# already signed in. Authenticator apps get a key of the suite's own, and passkeys
# are signed for the address the suite opens. Nobody hears of new blog articles on
# the bell (horatio.blog_bell): a notice to every account would change the bell's
# count in whatever other test is running then.
# World maps are on (#1534), and reach nothing outside: a city's tiles are taken from
# a small file of central Toronto's in the repository (frontend/e2e/world/), into a
# fresh folder each run, and addresses are placed from a made-up gazetteer in the API
# (HORATIO_FAKE_ADDRESSES, #1523), whose places all fall inside it. Every request the
# API makes over HTTP goes to a proxy that isn't there (port 9), so one to Protomaps,
# Nominatim or anywhere else fails at once, and with it the test that needed it.
# If this script is killed outright, the API is told to stop too (--pdeathsig).
E2E_TOTP_KEY="ZTJlIG9ubHk6IG5vdCBhIHJlYWwga2V5ICEhISEhISE="
NOWHERE=http://127.0.0.1:9
rm -rf "$UPLOADS" && mkdir -p "$UPLOADS"
rm -rf "$TILES" && mkdir -p "$TILES"
# Closed conversations' histories (#1466) in a folder standing in for the bucket,
# fresh each run like the pictures; the tests write made-up ones there too
# (horatio.conversation_samples), so the suite sees it as well as the API.
rm -rf "$HISTORIES" && mkdir -p "$HISTORIES"
export HORATIO_CONVERSATIONS_DIR="$HISTORIES"
HORATIO_COOKIE_SECURE=false HORATIO_FRONTEND_DIST="$ROOT/frontend/dist" HORATIO_UPLOAD_DIR="$UPLOADS" \
  HORATIO_AUTH_LIMITS=false HORATIO_TWO_STEP_FOR_CUSTODIANS=false HORATIO_TOTP_KEY="$E2E_TOTP_KEY" \
  HORATIO_WEBAUTHN_ORIGIN="http://localhost:$PORT" \
  HORATIO_DISCORD_BOT_TOKEN= HORATIO_SMTP_HOST= HORATIO_DARK_PACK_DIR= HORATIO_BLOG_BELL=false \
  HORATIO_WORLD_MAPS=true HORATIO_MAP_FILES_DIR="$MAP_FILES" HORATIO_MAP_TILES_DIR="$TILES" \
  HORATIO_MAP_TILES_SOURCE="$ROOT/frontend/e2e/world/toronto.pmtiles" HORATIO_FAKE_ADDRESSES=true \
  setpriv --pdeathsig TERM setsid uv run env -u NO_PROXY -u no_proxy HTTP_PROXY=$NOWHERE HTTPS_PROXY=$NOWHERE http_proxy=$NOWHERE https_proxy=$NOWHERE \
  "$ROOT/tools/watch-server.sh" uvicorn horatio.app:app --port "$PORT" --timeout-keep-alive 300 >"$LOG" 2>&1 < /dev/null 9>&- &
api=$!
stop_api() {
  kill -TERM -- "-$api" 2>/dev/null || kill -TERM "$api" 2>/dev/null || true
  wait "$api" 2>/dev/null || true
}
if $parallel; then
  trap 'stop_api; remove_stack' EXIT
else
  trap stop_api EXIT
fi
for _ in $(seq 1 30); do
  curl -sf "localhost:$PORT/api/health" >/dev/null && break
  sleep 1
done
curl -sf "localhost:$PORT/api/health" >/dev/null || fail "The API did not start; see $LOG"

cd "$ROOT/frontend"
if $parallel; then
  # Results of a slot of their own, so two runs from one worktree keep theirs.
  set -- --output "test-results-slot-$slot" "$@"
fi
HORATIO_E2E_URL="http://localhost:$PORT" npx playwright test "$@"
