# Pantry Pulse features

| Feature                       | Covers                                                          |
| ----------------------------- | --------------------------------------------------------------- |
| [MCP tools](mcp-tools.md)     | Tool list by scope, reads, adjustments, retries, refused writes |
| [Station scans](scans.md)     | Tag links, scans, replays, late scans, undo                     |
| [Dashboard](dashboard.md)     | Sign in, adjust, stale tabs, count check, add an item, lock     |

## Baseline

Launch and Doctor from [SKILL.md](../SKILL.md) have passed in this shell, and `pw open` has run. Drive the files in this order: each one uses the stock the one before it leaves. Define these helpers first:

```sh
AUTH="Authorization: Bearer $(token pantry:read%20pantry:write)"; READ="Authorization: Bearer $(token pantry:read)"
inspect() { ready && HOME="$RUN/home" npx -y @modelcontextprotocol/inspector@2.20.0 --cli --server-url "$URL/mcp" --stored-auth-only --format json "$@"; }
call() { local out code; out=$(inspect --header "$1" --method tools/call --tool-name "$2" --tool-args-json "$3" 2>&1); code=$?; echo "exit $code $(grep -m1 '^{' <<< "$out" | jq -c '.result // .error | .structuredContent // .content[0].text? // .message')"; }
stock() { rows "SELECT id, quantity FROM items WHERE id = '${1:-itm-coffee}'"; rows 'SELECT count(*) FROM inventory_events'; }
sees() { pw --raw run-code "async page => { await page.locator('$1').filter({ hasText: '$2' }).first().waitFor({ timeout: 20000 }); return 'saw: $2' }"; }
```

`stock` prints an item's count and the number of journal entries.

## Proof rules

- A success message is not proof. Read `stock` before and after.
- A refused or replayed write must change neither number.
- A restarted server signs with a new key: set `AUTH` and `READ` again.
- Never sleep for a fixed time. Wait for the text with `sees`.
