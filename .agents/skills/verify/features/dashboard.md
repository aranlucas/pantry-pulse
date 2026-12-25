# Dashboard

The household's page for stock, counts and the shopping queue. Only accounts on the admin list can open it.

## Sub-features

- Sign in and lock.
- Change a count with the plus and minus buttons.
- Refuse a correction from a tab that shows old stock.
- Walk through the counts that need a check.
- Add an item, also on a phone.

## How to get to it (user POV)

Open the site and choose **Sign in**. **Lock** is at the top right.

## Driving it with Playwright CLI

Preconditions: baseline, signed in by step 2 of [Station scans](scans.md).

1. Add a can of tomatoes, then remove it. Expect 4, then 3, both on the page and in the database.

   ```sh
   shown() { sees "#item-controls-$1 output" "$2"; }
   quiet goto "$URL/"; quiet click "getByRole('button', { name: 'Add one can of Canned tomatoes' })"; shown itm-tomatoes 4; stock itm-tomatoes
   quiet click "getByRole('button', { name: 'Remove one can of Canned tomatoes' })"; shown itm-tomatoes 3; stock itm-tomatoes
   ```

2. Open the link form, change the stock elsewhere, then save the old count. Expect `saw: Inventory changed before this correction completed.`, with the other change kept (5).

   ```sh
   quiet click "getByRole('button', { name: 'Link a tag' })"; quiet select "getByLabel('Pantry item')" itm-tomatoes
   quiet fill "getByLabel('Tag UID')" 'CC DD EE FF'; quiet fill "getByRole('spinbutton', { name: 'On hand' })" 9
   call "$AUTH" pantry_adjust '{"itemId":"itm-tomatoes","delta":2,"eventId":"verify-stale"}' > /dev/null
   quiet click "getByRole('button', { name: 'Save item' })"; sees '.form-error' 'Inventory changed before this correction completed.'; stock itm-tomatoes
   quiet click "getByRole('button', { name: 'Cancel' })"
   ```

3. Check the counts. Correct the first item by one and skip the rest. Expect `saw: 1 item checked`, and one item with a fresh count besides coffee.

   ```sh
   quiet goto "$URL/"; quiet click '.check-button'; quiet click "getByRole('button', { name: /^One more/ })"; quiet click '.check-confirm'
   while quiet click "getByRole('button', { name: 'Skip for now' })" > /dev/null; do :; done
   sees '.check-done h2' '1 item checked'; rows 'SELECT id, quantity FROM items WHERE counted_at IS NOT NULL'
   quiet click "getByRole('button', { name: 'Close pantry check' })"
   ```

4. Add an item at phone width. Expect the literal name in the list and one row.

   ```sh
   quiet resize 390 844; quiet click "getByRole('button', { name: 'Add item' })"; quiet fill "getByLabel('Item name')" '<b>Flour</b>'; quiet fill "getByLabel('Target')" 2
   quiet click "getByRole('dialog').getByRole('button', { name: 'Add item', exact: true })"; sees '.inventory-list' '<b>Flour</b>'; rows "SELECT name, quantity, target_quantity FROM items WHERE name LIKE '%Flour%'"
   pw screenshot --filename=phone.png > /dev/null; quiet resize 1280 800; pw screenshot --filename=dashboard.png > /dev/null
   ```

5. Lock the pantry and reload. Expect the sign-in button again, and `401` from the page.

   ```sh
   quiet click "getByRole('button', { name: 'Lock pantry dashboard' })"; quiet reload; sees button 'Sign in'
   pw --raw eval "fetch('/api/snapshot').then((r) => r.status)"
   ```

## Gotchas

- A new check card ignores taps for 300 ms, so a double tap cannot confirm an item nobody read.
- The fixture provider always signs in as the one admin. `test/dashboard.test.ts` covers refused accounts.
