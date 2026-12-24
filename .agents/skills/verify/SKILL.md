---
name: verify
description: Verify pantry-pulse by running the Worker and dashboard locally, then driving the MCP tools, the scan API and the browser dashboard. Use before shipping a change to inventory, MCP tools, sign-in, device scans or the dashboard UI; skip for docs-only, test-only or firmware-only changes.
---

# Verify pantry-pulse

`pnpm check` covers the suites. This drives the running app in its `e2e` mode: dummy secrets from `e2e/.dev.vars.e2e`, a fixture sign-in provider at `/fixture`, and a throwaway D1 database. Run everything from the repository root in one shell.

## Launch

Port 4173 must be free. It is part of the fixture issuer URL, so it cannot change and two runs (or `pnpm test:e2e`) cannot overlap.

```sh
OUT=$(mktemp -d); STATE=.cloudflare/e2e-state; DB=8bfb84c2-9c88-42f0-84d4-e3987d8d2284
rm -rf $STATE
pnpm exec cf d1 migrations apply $DB --local --persist-to $STATE
pnpm exec cf d1 raw $DB --local --persist-to $STATE --sql "$(cat scripts/seed.sql)"
pnpm exec vite --mode e2e --port 4173 --strictPort > $OUT/vite.log 2>&1 & VITE=$!
curl -s --retry 40 --retry-delay 1 --retry-connrefused http://127.0.0.1:4173/health
AUTH="Authorization: Bearer $(curl -s http://127.0.0.1:4173/fixture/mcp-token)"
READ="Authorization: Bearer $(curl -s 'http://127.0.0.1:4173/fixture/mcp-token?scope=pantry:read')"
inspect() { npx -y @modelcontextprotocol/inspector@2.20.0 --cli --server-url http://127.0.0.1:4173/mcp --stored-auth-only --format json "$@"; }
pw() { (cd $OUT && npx -y @playwright/cli@latest -s=pantry "$@"); }
```

Ready when `/health` returns `"status":"ok"`; it queries D1, so 503 means the migrations did not apply. A restarted server signs with a new key: fetch the tokens again.

## Drive the MCP tools

```sh
inspect --method tools/list
inspect --header "$AUTH" --method tools/list --strict
inspect --header "$READ" --method tools/list
inspect --header "$AUTH" --method tools/call --tool-name pantry_snapshot --tool-arg search=coffee
inspect --header "$AUTH" --method tools/call --tool-name pantry_adjust --tool-args-json '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0001"}'
```

Expect in order: exit **3**; exit **0** with four tools; only `pantry_snapshot` and `shopping_queue_export`; one bag of coffee; `"quantity":2` with `"idempotentReplay":false`.

Now try to break it. The first call must replay without adding stock; the other three must exit **5**.

```sh
inspect --header "$AUTH" --method tools/call --tool-name pantry_adjust --tool-args-json '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0001"}'
inspect --header "$AUTH" --method tools/call --tool-name pantry_adjust --tool-args-json '{"itemId":"itm-coffee","delta":5,"eventId":"verify-0001"}'
inspect --header "$AUTH" --method tools/call --tool-name pantry_adjust --tool-args-json '{"itemId":"itm-coffee","delta":-9,"eventId":"verify-0002"}'
inspect --header "$READ" --method tools/call --tool-name pantry_adjust --tool-args-json '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0003"}'
```

## Drive a station scan and the dashboard

Link a tag, scan it as the RFID station would, then undo the scan in the browser.

```sh
inspect --header "$AUTH" --method tools/call --tool-name pantry_link_item --tool-args-json '{"itemId":"itm-coffee","rfidUid":"A1B2C3D4"}'
scan() { curl -s -w '\n%{http_code}\n' -H "Authorization: Bearer $1" -H 'content-type: application/json' -d '{"eventId":"evt-verify-1","tagUid":"A1B2C3D4","mode":"consume"}' http://127.0.0.1:4173/api/device/scans; }
DEVICE=$(sed -n 's/^DEVICE_TOKEN=//p' e2e/.dev.vars.e2e)
scan wrong-token
scan $DEVICE
pw open http://127.0.0.1:4173/
pw click "getByRole('button', { name: 'Sign in' })"
pw click "getByRole('button', { name: 'Undo use of Coffee beans' })"
pw eval "document.querySelector('.notice-success').textContent"
scan $DEVICE
pw reload
pw eval "document.querySelector('#item-controls-itm-coffee output').textContent"
pw screenshot --filename=dashboard.png
pw console
```

Expect 401, then 201; the notice "Last Coffee beans scan undone."; 200 for the replayed scan; and stock still `2`. Look at `$OUT/dashboard.png`. `pw snapshot` lists every control by role and name.

More cases worth trying: a scan of an unlinked tag, a scan with `ageMs` older than the last count (stock must not move), an edit from a stale tab (`409 inventory_conflict`), and the page at 390 px wide (`pw resize 390 844`).

## Clean up

```sh
pw close; kill $VITE; rm -rf $STATE
```

## Report

Give each command, its exit code and the output that proves the change. If launch failed, quote `$OUT/vite.log`. State that sign-in was the fixture provider. Real OAuth, ESP32 hardware and remote D1 stay unverified; the deployed `/mcp` changes the real household pantry, so write to it only with the user's go-ahead.
