---
name: verify
description: Verify pantry-pulse by running the Worker and dashboard locally, then driving the MCP tools, the scan API and the browser dashboard. Use before shipping a change to inventory, MCP tools, sign-in, device scans or the dashboard UI; skip for docs-only, test-only or firmware-only changes.
---

# Verify pantry-pulse

`pnpm check` covers the suites. This drives the running app in its `e2e` mode: dummy secrets from `e2e/.dev.vars.e2e`, a fixture sign-in provider at `/fixture`, and a throwaway D1 database. No real secrets. Do not use `pnpm dev` here: it loads them through Varlock.

## Launch

Run every block from the repository root, in one shell (zsh or bash). It needs Node 26, pnpm, `curl`, `jq`, `lsof`, `openssl`, `sqlite3` and Google Chrome. Each run has its own database, Worker registry, proxy, port and browser, so runs in separate checkouts can share a machine. Vite refuses a second server in one checkout. Packages install from an empty temporary home, so your own pnpm store stays untouched.

```sh
RUN=$(mktemp -d) && : > "$RUN/.verify-run" || RUN=; EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d)}; APP= SERVER= APP_PORT=; mkdir -p "$EVIDENCE" "$RUN/home" "$RUN/e2e"
NAME=verify.pantry-pulse; DB=8bfb84c2-9c88-42f0-84d4-e3987d8d2284
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
until_ok() { for _ in $(seq 90); do "$@" > /dev/null 2>&1 && return 0; sleep 1; done; echo "timed out: $*" >&2; return 1; }
unset PORTLESS_PORT; export PORTLESS_STATE_DIR=$RUN/portless PORTLESS_HTTPS=0 PORTLESS_SYNC_HOSTS=0
portless() { [ -n "$PORTLESS_PORT" ] || { echo 'no proxy was started' >&2; return 1; }; node_modules/.bin/portless "$@"; }
d1() { HOME="$RUN/home" node_modules/.bin/cf d1 "$@" --local --persist-to "$RUN/e2e/state"; }
app() { exec env HOME="$RUN/home" E2E_DIR="$RUN/e2e" CLOUDFLARE_DEV_REGISTRY_PATH="$RUN/registry" node_modules/.bin/portless run --no-worktree --name $NAME node_modules/.bin/vite --mode e2e; }
prepare() { HOME="$RUN/home" CI=1 HUSKY=0 pnpm install --frozen-lockfile && d1 migrations apply $DB && d1 raw $DB --sql "$(cat scripts/seed.sql)"; }
gone() { ! kill -0 "$1" 2> /dev/null; }
up() { ! kill -0 "$APP" 2> /dev/null || curl -sf "$URL/health"; }
launch() {
  prepare > "$EVIDENCE/prepare.log" 2>&1 < /dev/null || { echo 'STOP: prepare failed' >&2; tail -20 "$EVIDENCE/prepare.log"; return 1; }
  export PORTLESS_PORT=$(free_port)
  URL=http://$NAME.localhost:$PORTLESS_PORT
  sed "s#^BETTER_AUTH_URL=.*#BETTER_AUTH_URL=$URL#" e2e/.dev.vars.e2e > "$RUN/e2e/.dev.vars.e2e"
  app > "$EVIDENCE/vite.log" 2>&1 < /dev/null & APP=$!
  until_ok up && curl -sf "$URL/health" > /dev/null || { tail -20 "$EVIDENCE/vite.log"; return 1; }
  APP_PORT=$(portless list --json | jq -r '.routes[0].port'); SERVER=$(lsof -t -nP -iTCP:"$APP_PORT" -sTCP:LISTEN)
}
launch && echo "serving $URL"
```

`/health` queries D1. The seed is seven items; coffee beans have one bag of two.

## Doctor

It changes nothing. It exits non-zero when any check fails, and `inspect`, `scan` and `pw` refuse to run until it has passed. Run it again whenever something looks wrong.

```sh
check() { local what=$1; shift; if "$@" > /dev/null 2>&1; then echo "ok    $what"; else echo "FAIL  $what"; BAD=1; fi; }
route() { portless list --json | jq -e --arg host "$NAME.localhost" --argjson pid "$APP" '.routes[] | select(.hostname == $host and .pid == $pid)'; }
listeners() { lsof -nP -iTCP:"$PORTLESS_PORT,$APP_PORT" -sTCP:LISTEN -Fn | grep '^n' | sort -u; }
loopback() { [ "$(listeners | wc -l)" -ge 2 ] && ! listeners | grep -v -E '^n(127\.0\.0\.1|\[::1\]):'; }
source_is() { curl -sf "$URL/@fs$PWD/package.json?raw" | grep -q pantry-pulse; }
D1_FILE=$(find "$RUN/e2e/state" -name '*.sqlite' ! -name 'metadata*' | head -1); rows() { sqlite3 -readonly "$D1_FILE" "$1"; }
migrated() { [ "$(rows 'SELECT count(*) FROM d1_migrations')" -eq "$(find migrations -name '*.sql' | wc -l)" ]; }
closed() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/snapshot")" = 401 ]; }
token() { curl -sf "$URL/fixture/mcp-token?scope=$1" | grep -E '^ey'; }
doctor() { BAD=0; rm -f "$RUN/ready"; check 'app is running' kill -0 "$APP"; check 'proxy is ours' portless doctor; check 'route belongs to our process' route; check 'every server is on loopback' loopback; check 'it serves this checkout' source_is; check 'Worker and database answer' curl -sf "$URL/health"; check 'every migration ran' migrated; check 'signed-out API is closed' closed; check 'fixture sign-in issues tokens' token pantry:read; [ "$BAD" = 0 ] && touch "$RUN/ready"; }
ready() { [ -f "$RUN/ready" ] || { echo 'refused: run doctor first' >&2; return 1; }; }
pw() { ready && (cd "$EVIDENCE" && HOME="$RUN/home" npx -y @playwright/cli@0.1.27 -s="pantry-$PORTLESS_PORT" "$@"); }
quiet() { local out; out=$(pw "$@") || { echo "$out"; return 1; }; ! grep -A3 '^### Error' <<< "$out"; }
doctor && pw open "$URL/" | head -1
```

## Drive

Follow the [feature map](features/README.md) in order. For a narrow change, drive the features it touches and their preconditions.

## Evidence

`$EVIDENCE` holds the logs and screenshots, outside the repository. Open every screenshot. Check the stock and the journal with `rows` too, not only the page.

## Clean up

This works when the app has already died. It stops the server by its own process ID too, because the server outlives a killed Portless wrapper.

```sh
touch "$RUN/ready"; pw close
for pid in "$APP" "$SERVER"; do [ -z "$pid" ] || ! kill "$pid" 2> /dev/null || until_ok gone "$pid"; done
[ -z "$PORTLESS_PORT" ] || { portless list --json | jq -c .routes; [ -s "$PORTLESS_STATE_DIR/proxy.pid" ] && portless proxy stop; }
[ -z "$PORTLESS_PORT" ] || lsof -nP -iTCP:"$PORTLESS_PORT${APP_PORT:+,$APP_PORT}" -sTCP:LISTEN || echo 'ports free'
[ -f "${RUN:?}/.verify-run" ] && rm -rf "$RUN"; git status --short; ls "$EVIDENCE" && echo "evidence: $EVIDENCE"
```

Expect `[]`, `ports free` and no new changes.

## Report

Give each command, its exit code and the output that proves the change. If launch failed, quote `prepare.log` or `vite.log`. State that sign-in was the fixture provider. Real OAuth, ESP32 hardware and remote D1 stay unverified; the deployed `/mcp` changes the real household pantry, so write to it only with the user's go-ahead.
