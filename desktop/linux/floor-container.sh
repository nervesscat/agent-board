#!/usr/bin/env bash
# Runs inside the Ubuntu 20.04 container of floor-test.sh (as root). Installs /pkg/agent-board.deb with apt
# (its dependencies come from the repos), starts the packed server as the app does, and checks
# /api/health. Then the reproduction: the same app with /fixture/better_sqlite3.node (the Node build).
set -uo pipefail

failures=0
ok() { printf 'ok   %s\n' "$*"; }
bad() {
  printf 'FAIL %s\n' "$*"
  failures=$((failures + 1))
}

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq curl ca-certificates >/dev/null 2>&1
echo "system: $(grep PRETTY_NAME /etc/os-release | cut -d= -f2 | tr -d '"'), $(ldd --version | head -1)"
if apt-get install -y -qq /pkg/agent-board.deb >/tmp/install.log 2>&1; then
  ok "the .deb installs with apt on Ubuntu 20.04"
else
  tail -20 /tmp/install.log
  bad "the .deb does not install on Ubuntu 20.04"
  exit 1
fi

app=/opt/CrossBoard

# Starts the server of an app folder on a port, the environment the desktop app gives it. Sets SERVER_PID: a
# job started in a command substitution is not this shell's child, so `wait` could not reap it.
start_server() {
  local folder=$1 port=$2 data=/tmp/data-$2
  mkdir -p "$data"
  (
    cd "$folder/resources/board" || exit 1
    exec env ELECTRON_RUN_AS_NODE=1 HOST=127.0.0.1 NITRO_HOST=127.0.0.1 PORT="$port" NITRO_PORT="$port" \
      BOARD_ENV=production DATA_DIR="$data" BOARD_URL="http://127.0.0.1:$port" \
      "$folder/agent-board" .output/server/index.mjs
  ) >"/tmp/server-$port.log" 2>&1 &
  SERVER_PID=$!
}

# Waits for /api/health to answer {"ok":true} on a port, up to 90 seconds.
wait_health() {
  local port=$1 body=""
  for _ in $(seq 1 90); do
    body=$(curl -fsS "http://127.0.0.1:$port/api/health" 2>/dev/null || true)
    if [ -n "$body" ]; then
      printf '%s\n' "$body"
      return 0
    fi
    sleep 1
  done
  return 1
}

# 1. The packaged app on Ubuntu 20.04: the server starts and answers.
start_server "$app" 9310
if body=$(wait_health 9310) && grep -q '"ok":true' <<<"$body"; then
  ok "the packed server answers /api/health on Ubuntu 20.04: $body"
else
  bad "the packed server does not answer /api/health on Ubuntu 20.04"
  tail -20 /tmp/server-9310.log
fi
# Stops it as a logout would (SIGTERM), and KILLs it if it has not gone in 10 seconds.
kill "$SERVER_PID" 2>/dev/null || true
for _ in $(seq 1 10); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 1; done
kill -KILL "$SERVER_PID" 2>/dev/null || true
wait "$SERVER_PID" 2>/dev/null || true

# 2. The reproduction: the Node build of better-sqlite3 needs a glibc newer than Ubuntu 20.04's 2.31 (the loader
# names the first version it lacks, GLIBC_2.33 for this build), so the server must stop with that message.
rm -rf /tmp/old-app
cp -a "$app" /tmp/old-app
cp /fixture/better_sqlite3.node /tmp/old-app/resources/board/.output/server/node_modules/better-sqlite3/build/Release/better_sqlite3.node
start_server /tmp/old-app 9320
# Bounded: a server that keeps running fails the reproduction at once, instead of hanging the container.
for _ in $(seq 1 60); do kill -0 "$SERVER_PID" 2>/dev/null || break; sleep 1; done
if kill -0 "$SERVER_PID" 2>/dev/null; then
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  status=124
else
  wait "$SERVER_PID" 2>/dev/null
  status=$?
fi
missing=$(grep -o "GLIBC_2\.[0-9]*' not found" /tmp/server-9320.log | head -1 || true)
if [ "$status" -ne 0 ] && grep -qE "GLIBC_2\.(3[2-9]|[4-9][0-9])' not found" /tmp/server-9320.log; then
  ok "the reproduction stops the server (exit $status) with \`$missing\`, which Ubuntu 20.04 does not have"
else
  bad "the reproduction did not fail with a glibc newer than 2.31 (exit $status)"
  grep -v "^ *at \|^\s*$" /tmp/server-9320.log | tail -5 | cut -c1-300
fi

if [ "$failures" -eq 0 ]; then echo "floor: all checks passed"; else echo "floor: $failures check(s) failed"; fi
exit "$failures"
