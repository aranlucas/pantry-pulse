# MCP tools

An assistant reads the pantry and changes stock through four tools at `/mcp`. The token's scopes decide which tools exist for it.

## Sub-features

- Refuse callers without a token, and hide write tools from read-only ones.
- Look up items, and export the shopping queue.
- Adjust stock once per event ID, however often it is sent.
- Refuse changes that make no sense, with an error the assistant can read.

## How to get to it (user POV)

Connect an assistant to `<origin>/mcp` as an OAuth connector, then ask it what is running low.

## Driving it with MCP Inspector

Preconditions: baseline only. Inspector exits 3 for a missing sign-in and 5 for a tool error.

1. List the tools with no token, a full one and a read-only one. Expect exit 3, then four tools, then only `pantry_snapshot` and `shopping_queue_export`.

   ```sh
   inspect --method tools/list > /dev/null 2>&1; echo "exit $?"
   for who in "$AUTH" "$READ"; do inspect --header "$who" --method tools/list 2> /dev/null | jq -c '[.result.tools[].name]'; done
   ```

2. Look up coffee, then export the queue. Expect one bag of coffee with target 2, and a list that includes `Coffee beans — 1 bag`.

   ```sh
   call "$READ" pantry_snapshot '{"search":"coffee"}'; call "$READ" shopping_queue_export '{}'
   ```

3. Add a bag, then send the same event again. Expect quantity 2 twice, `"idempotentReplay":false` then `true`, and one journal entry.

   ```sh
   call "$AUTH" pantry_adjust '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0001"}'
   call "$AUTH" pantry_adjust '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0001"}'; stock
   ```

4. Try to break it: reuse the event ID for another change, take more than there is, write with a read-only token, name an unknown item. Expect exit 5 four times and unchanged stock.

   ```sh
   call "$AUTH" pantry_adjust '{"itemId":"itm-coffee","delta":5,"eventId":"verify-0001"}'
   call "$AUTH" pantry_adjust '{"itemId":"itm-coffee","delta":-9,"eventId":"verify-0002"}'
   call "$READ" pantry_adjust '{"itemId":"itm-coffee","delta":1,"eventId":"verify-0003"}'
   call "$AUTH" pantry_adjust '{"itemId":"itm-nothing","delta":1,"eventId":"verify-0004"}'; stock
   ```

## Gotchas

- An event ID that was refused is not used up. The same ID can still carry a valid change.
- Tool errors must be plain sentences. A stack trace or `Pantry operation failed` for a bad request is a bug.
