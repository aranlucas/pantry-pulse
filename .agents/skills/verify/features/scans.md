# Station scans

The RFID station posts a scan when someone takes or adds an item. It may send a scan twice, or hours late, and stock must still be right.

## Sub-features

- Link a tag to an item.
- Apply a scan once, for the station's own token only.
- Ignore a scan that an earlier count already includes.
- Undo the newest scan from the dashboard, once.

## How to get to it (user POV)

Hold a tagged item to the station. The dashboard shows it under **Recent scans**, with **Undo** beside the newest one.

## Driving it with curl and Playwright CLI

Preconditions: baseline, and coffee at 2 bags from [MCP tools](mcp-tools.md).

1. Link a tag, then scan with a wrong token and the right one. Expect `401`, then `201` and one bag left.

   ```sh
   call "$AUTH" pantry_link_item '{"itemId":"itm-coffee","rfidUid":"A1B2C3D4"}'
   DEVICE=$(sed -n 's/^DEVICE_TOKEN=//p' e2e/.dev.vars.e2e)
   scan() { ready && curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $1" -H 'content-type: application/json' -d "$2" "$URL/api/device/scans"; }
   USED='{"eventId":"evt-verify-1","tagUid":"A1B2C3D4","mode":"consume"}'
   scan wrong-token "$USED"; scan "$DEVICE" "$USED"; stock
   ```

2. Sign in and undo the scan. Expect `saw: Last Coffee beans scan undone.` and 2 bags.

   ```sh
   quiet goto "$URL/"; quiet click "getByRole('button', { name: 'Sign in' })"
   quiet click "getByRole('button', { name: 'Undo use of Coffee beans' })"; sees .notice-success 'Last Coffee beans scan undone.'; stock
   ```

3. Let the station send the same scan again. Expect `200`, and stock still 2.

   ```sh
   scan "$DEVICE" "$USED"; stock
   ```

4. Count the shelf, then send a scan from an hour before the count. Expect `200` for the count and `201` for the scan. Stock stays 2: the count already included it.

   ```sh
   pw --raw eval "fetch('/api/items/itm-coffee/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ onHand: 2 }) }).then((r) => r.status)"
   scan "$DEVICE" '{"eventId":"evt-verify-late","tagUid":"A1B2C3D4","mode":"consume","ageMs":3600000}'; stock
   quiet reload; sees '#activity-view' 'Already in your count'; pw screenshot --full-page --filename=scans.png > /dev/null
   ```

5. Scan a tag nobody linked, and send a broken request. Expect `404` and `422`, and no new journal entry.

   ```sh
   scan "$DEVICE" '{"eventId":"evt-verify-2","tagUid":"FFFFFFFF","mode":"consume"}'; scan "$DEVICE" '{"eventId":"evt-verify-3","tagUid":"A1B2C3D4","mode":"eat"}'; stock
   ```

## Gotchas

- The station drops scans refused with a 4xx, so a wrong 4xx loses a real change.
- Undo works on the newest scan only, and not after a count.
