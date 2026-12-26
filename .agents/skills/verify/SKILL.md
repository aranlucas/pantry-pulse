---
name: verify
description: Verify pantry-pulse by running the Worker and dashboard locally, then driving the MCP tools, the scan API and the browser dashboard. Use before shipping a change to inventory, MCP tools, sign-in, device scans or the dashboard UI; skip for docs-only, test-only or firmware-only changes.
---

# Verify pantry-pulse

`pnpm check` covers the suites. This drives the running app in its `e2e` mode: dummy secrets from `e2e/.dev.vars.e2e`, a fixture sign-in provider at `/fixture`, and a throwaway D1 database. No real secrets. Do not use `pnpm dev` here: it loads them through Varlock.

## Launch

Use bash or zsh with `ps`, `lsof` and `jq`. Keep the shell open. Logs go in a private session under `VERIFY_EVIDENCE` or a temporary directory.

Run every block from the repository root, in one shell (zsh or bash). It needs Node 26, pnpm, `curl`, `jq`, `lsof`, `openssl`, `sqlite3` and Google Chrome. Each run has its own database, Worker registry, proxy, port and browser, so runs in separate checkouts can share a machine. Vite refuses a second server in one checkout. Packages install from an empty temporary home, so your own pnpm store stays untouched.

```sh
stamp() { printf '%s\0' "${PROXY-unset}" "$RUN" "$EVIDENCE" "$PWD" "$PORTLESS_STATE_DIR" "$PORTLESS_HTTPS" "$PORTLESS_SYNC_HOSTS" "${APP-unset}" "${SERVER-unset}" "${PORTLESS_PORT-unset}" "${APP_PORT-unset}" "${URL-unset}"; }
save_run() { stamp > "$RUN/.verify-run"; }
valid_run() {
  [ -n "$RUN" ] && [ "$RUN" = "$ROOT_DIR" ] && [ -d "$EVIDENCE" ] && [ ! -L "$PORTLESS_STATE_DIR" ] && [ "$PORTLESS_STATE_DIR" = "$RUN/portless" ] &&
  [ ! -L "$RUN/.verify-run" ] && [ -f "$RUN/.verify-run" ] && stamp | cmp -s - "$RUN/.verify-run" &&
  [ "$(cd "$RUN" && pwd -P)" = "$RUN" ] && [ "$(cd "$EVIDENCE" && pwd -P)" = "$EVIDENCE" ]
}
setup_run() {
  RUN= ROOT_DIR= PROXY= EVIDENCE= APP= SERVER= PORTLESS_PORT= APP_PORT= URL=
  RUN=$(mktemp -d "${TMPDIR:-/tmp}/verify.XXXXXXXX") && [ -n "$RUN" ] && RUN=$(cd "$RUN" && pwd -P) || return 1
  ROOT_DIR=$RUN
  EVIDENCE=${VERIFY_EVIDENCE:-$(mktemp -d "${TMPDIR:-/tmp}/verify.XXXXXXXX")} && [ -n "$EVIDENCE" ] && mkdir -p "$EVIDENCE" &&
  EVIDENCE=$(cd "$EVIDENCE" && pwd -P) && EVIDENCE=$(mktemp -d "$EVIDENCE/session.XXXXXXXX") || return 1
  case "$EVIDENCE/" in "$RUN/"*|"$PWD/"*) return 1;; esac
  export PORTLESS_STATE_DIR="$RUN/portless" PORTLESS_HTTPS=0 PORTLESS_SYNC_HOSTS=0 PORTLESS_PORT
  mkdir "$RUN/home" "$RUN/e2e" && save_run && echo "run $RUN evidence $EVIDENCE"
}
snapshot() {
  local uid
  valid_run && uid=$(id -u) && [ -n "$uid" ] || return 1
  procs=$(ps -axo pid=,ppid=,comm=) && awk -v p="$$" 'NF>=3 {seen[$1]=1; if ($1==p) parent=$2} END{exit !seen[parent]}' <<< "$procs" || return 1
  { handles=$(lsof -nP -a -u "$uid" -d cwd,1,2,9 -Fpfan); } 9< "$RUN/.verify-run" &&
  awk -v p="$$" -v dir="$PWD" -v mark="$RUN/.verify-run" '/^p/{pid=substr($0,2)} /^f/{fd=$0} pid==p && fd=="fcwd" && $0=="n"dir {cwd=1} pid==p && fd=="f9" && $0=="n"mark {ok=1} END{exit !(ok && cwd)}' <<< "$handles"
}
owns() {
  awk -v p="$1" '$1==p && $0 ~ /(^|[[:space:]\/])node$/ {ok=1} END{exit !ok}' <<< "$procs" &&
  awk -v p="$1" -v dir="$PWD" -v file="$2" '
    /^p/{pid=substr($0,2)} /^f/{fd=$0; mode=""} /^a/{mode=$0}
    pid==p && fd=="fcwd" && $0=="n"dir {cwd=1}
    pid==p && fd=="f2" && mode=="aw" && $0=="n"file {logfile=1}
    END{exit !(cwd && logfile)}' <<< "$handles"
}
proxy_ok() { local report; report=$(portless doctor) && grep -q 'PID file points to the responding proxy' <<< "$report"; }
remember_proxy() { proxy_ok && PROXY=$(cat "$PORTLESS_STATE_DIR/proxy.pid") && [ -n "$PROXY" ] && save_run; }
listener() { lsof -nP -t -a -iTCP:"$1" -sTCP:LISTEN; }
each_server() { "$1" "$APP" "$EVIDENCE/vite.log" && "$1" "$SERVER" "$EVIDENCE/vite.log"; }
live_run() { snapshot && each_server owns && [ "$(cat "$PORTLESS_STATE_DIR/proxy.pid")" = "$PROXY" ] && owns "$PROXY" "$PORTLESS_STATE_DIR/proxy.log" && proxy_ok; }
NAME=verify.pantry-pulse; DB=8bfb84c2-9c88-42f0-84d4-e3987d8d2284
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
until_ok() { for _ in $(seq 90); do "$@" > /dev/null 2>&1 && return 0; sleep 1; done; echo "timed out: $*" >&2; return 1; }
portless() { [ -n "$PORTLESS_PORT" ] && HOME="$RUN/home" node_modules/.bin/portless "$@"; }
d1() { HOME="$RUN/home" node_modules/.bin/cf d1 "$@" --local --persist-to "$RUN/e2e/state"; }
app() { exec env HOME="$RUN/home" E2E_DIR="$RUN/e2e" CLOUDFLARE_DEV_REGISTRY_PATH="$RUN/registry" node_modules/.bin/portless run --no-worktree --name "$NAME" node_modules/.bin/vite --mode e2e; }
prepare() { HOME="$RUN/home" CI=1 HUSKY=0 pnpm install --frozen-lockfile && d1 migrations apply "$DB" && d1 raw "$DB" --sql "$(cat scripts/seed.sql)"; }
up() { ! kill -0 "$APP" 2> /dev/null || curl -sf "$URL/health"; }
launch() {
  prepare > "$EVIDENCE/prepare.log" 2>&1 < /dev/null || { echo 'STOP: prepare failed' >&2; tail -20 "$EVIDENCE/prepare.log"; return 1; }
  PORTLESS_PORT=$(free_port) && [ -n "$PORTLESS_PORT" ] || return 1
  URL=http://$NAME.localhost:$PORTLESS_PORT; save_run || return 1
  sed "s#^BETTER_AUTH_URL=.*#BETTER_AUTH_URL=$URL#" e2e/.dev.vars.e2e > "$RUN/e2e/.dev.vars.e2e" || return 1
  app > "$EVIDENCE/vite.log" 2>&1 < /dev/null & APP=$!
  save_run && until_ok up && remember_proxy && curl -sf "$URL/health" > /dev/null || { tail -20 "$EVIDENCE/vite.log"; return 1; }
  data=$(portless list --json) && APP_PORT=$(jq -er --argjson p "$APP" '.routes[] | select(.pid==$p) | .port' <<< "$data") &&
  save_run && SERVER=$(listener "$APP_PORT") && save_run && live_run
}
setup_run && launch && echo "serving $URL"
```

`/health` queries D1. The seed is seven items; coffee beans have one bag of two.

## Doctor

It changes nothing. It exits non-zero when any check fails, and `inspect`, `scan` and `pw` refuse to run until it has passed. Run it again whenever something looks wrong.

```sh
check() { local what=$1; shift; if "$@" > /dev/null 2>&1; then echo "ok    $what"; else echo "FAIL  $what"; BAD=1; fi; }
route() { portless list --json | jq -e --arg host "$NAME.localhost" --argjson pid "$APP" '.routes[] | select(.hostname == $host and .pid == $pid)'; }
listeners() { local info; info=$(lsof -nP -iTCP:"$PORTLESS_PORT,$APP_PORT" -sTCP:LISTEN -Fn) && grep '^n' <<< "$info" | sort -u; }
loopback() { [ "$(listeners | wc -l)" -ge 2 ] && ! listeners | grep -v -E '^n(127\.0\.0\.1|\[::1\]):'; }
source_is() { curl -sf "$URL/@fs$PWD/package.json?raw" | grep -q pantry-pulse; }
D1_FILE=$(valid_run && find "$RUN/e2e/state" -name '*.sqlite' ! -name 'metadata*' | head -1); rows() { sqlite3 -readonly "$D1_FILE" "$1"; }
migrated() { [ "$(rows 'SELECT count(*) FROM d1_migrations')" -eq "$(find migrations -name '*.sql' | wc -l)" ]; }
closed() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL/api/snapshot")" = 401 ]; }
token() { curl -sf "$URL/fixture/mcp-token?scope=$1" | grep -E '^ey'; }
doctor() { valid_run && rm -f "$RUN/ready" && live_run || return 1; BAD=0; check 'app is running' kill -0 "$APP"; check 'route belongs to our process' route; check 'every server is on loopback' loopback; check 'it serves this checkout' source_is; check 'Worker and database answer' curl -sf "$URL/health"; check 'every migration ran' migrated; check 'signed-out API is closed' closed; check 'fixture sign-in issues tokens' token pantry:read; [ "$BAD" = 0 ] && touch "$RUN/ready"; }
ready() { valid_run && [ -f "$RUN/ready" ] || { echo 'refused: run doctor first' >&2; return 1; }; }
pw() { ready && (cd "$EVIDENCE" && HOME="$RUN/home" npx -y @playwright/cli@0.1.27 -s="pantry-${EVIDENCE##*.}" "$@"); }
quiet() { local out; out=$(pw "$@") || { echo "$out"; return 1; }; ! grep -A3 '^### Error' <<< "$out"; }
doctor && printf '%s\n' '{"browser":{"launchOptions":{"args":["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1"]}}}' > "$RUN/browser" &&
pw open "$URL/" --config="$RUN/browser"
```

## Drive

Follow the [feature map](features/README.md) in order. For a narrow change, drive the features it touches and their preconditions.

## Evidence

`$EVIDENCE` holds the logs and screenshots, outside the repository. Open every screenshot. Check the stock and the journal with `rows` too, not only the page.

## Clean up

Use the same shell even after a failed launch. A stopped server is fine. On any error keep the run and evidence for inspection. Each live PID must be running Node in the checkout with this session’s log open for writing.

```sh
safe_pid() {
  [ -z "$1" ] && return 0
  [[ "$1" =~ ^[1-9][0-9]*$ ]] && [ "$1" -gt 1 ] || return 1
  if kill -0 "$1" 2>/dev/null; then owns "$1" "$2"; else ! awk -v p="$1" '$1==p {found=1} END{exit !found}' <<< "$procs"; fi
}
stop_pid() {
  [ -n "$1" ] && kill -0 "$1" 2>/dev/null || return 0
  snapshot && owns "$1" "$2" && kill "$1" || return 1
  for i in $(seq 50); do kill -0 "$1" 2>/dev/null || return 0; sleep .2; done; return 1
}
clean_up() {
  local proxy= log i routes
  snapshot || return 1
  log=$PORTLESS_STATE_DIR/proxy.log
  if [ -n "$PROXY" ] || [ -e "$PORTLESS_STATE_DIR/proxy.pid" ]; then
    proxy=$(cat "$PORTLESS_STATE_DIR/proxy.pid") && [ -n "$proxy" ] && [ "$proxy" = "${PROXY:-$proxy}" ] && owns "$proxy" "$log" && proxy_ok || return 1
  fi
  each_server safe_pid || return 1
  if [ -f "$RUN/browser" ]; then (cd "$EVIDENCE" && HOME="$RUN/home" npx -y @playwright/cli@0.1.27 -s="pantry-${EVIDENCE##*.}" close) || return 1; fi
  each_server stop_pid || return 1
  if [ -n "$proxy" ]; then
    routes=$(portless list --json) && jq -e '.routes == []' <<< "$routes" && snapshot && owns "$proxy" "$log" &&
    [ "$(cat "$PORTLESS_STATE_DIR/proxy.pid")" = "$proxy" ] && portless proxy stop || return 1
  fi
  snapshot && awk -v e="n$EVIDENCE/" -v l="n$log" '/^f/{fd=$0} fd=="f2" && (index($0,e)==1 || $0==l) {busy=1} END{exit busy}' <<< "$handles" &&
  node -e 'for(const p of process.argv.slice(1).filter(Boolean)) {const s=require("net").createServer();s.listen(+p,"127.0.0.1",()=>s.close())}' "$PORTLESS_PORT" "$APP_PORT" &&
  valid_run && rm -rf "${RUN:?}" && [ -d "$EVIDENCE" ] && git status --short && echo "ports free; evidence: $EVIDENCE"
}
clean_up
```

## Report

Give each command, its exit code and the output that proves the change. If launch failed, quote `prepare.log` or `vite.log`. State that sign-in was the fixture provider. Real OAuth, ESP32 hardware and remote D1 stay unverified; the deployed `/mcp` changes the real household pantry, so write to it only with the user's go-ahead.
