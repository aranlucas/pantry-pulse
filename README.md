# Pantry Pulse

[![CI](https://img.shields.io/github/actions/workflow/status/aranlucas/pantry-pulse/ci.yml?branch=main&label=CI)](https://github.com/aranlucas/pantry-pulse/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Pantry Pulse is a private household RFID pantry station with a React dashboard,
Cloudflare Worker, D1 inventory, and guarded MCP access. It is designed for one
household rather than a hosted multi-tenant service.

For product priorities and acceptance goals, see [the roadmap](ROADMAP.md).
[Design direction and concept artwork](docs/design/spec.md) guide the interface;
the images are concepts, not deployment screenshots.

## Linking and stock corrections

`POST /api/items/:id/link` changes only supplied metadata fields. Omitted fields are preserved; a `null` RFID or catalog field clears that link, while `null` `unit`, `target`, or `onHand` leaves the existing value unchanged. Catalog provider and item ID must form a complete pair after the update.

A non-null `onHand` is an absolute stock correction. Send `expectedQuantity` with the count the editor originally displayed to reject stale edits with `409 inventory_conflict`. If it is omitted, the command checks the count read when the request starts. The stock change, metadata, and inventory event commit together, or none do. On conflict, refresh the pantry and reopen the item before retrying. The dashboard sends a correction only when its on-hand field changed; MCP metadata linking never changes stock.

Any non-null `onHand`, including one equal to the current count, also records `countedAt`: the last time someone stated the absolute count. An unchanged count updates `countedAt` only and adds no inventory event. Item creation records the initial count. Station scans and +/- adjustments are relative changes and never confirm a total. The shopping queue's **Count is right** button sends `{ "onHand": n, "expectedQuantity": n }`, so a count that changed since the page loaded gets the same `409 inventory_conflict`.

`POST /api/events/:id/undo` (dashboard session) undoes the newest station scan once. It journals a compensating entry that names the scan (`reverts_event_id`, unique), so repeating the request returns the first undo with `200` instead of applying it twice, and the station replaying the original scan later is also a no-op. It answers `409 scan_not_undoable` for any older scan, a scan a count already includes, or a scan that was already undone, and `409 negative_inventory` if reversing a restock would leave less than zero. Migration `0006_undo_scan.sql` adds the column; apply it before deploying the Worker (`pnpm db:migrate:remote` is the owner's decision, not part of any check).

### Pantry check

**Check counts** on the dashboard walks through every item whose count needs a check, not only the low ones: confirm the count, correct it, or skip it. Going back and leaving a saved count alone keeps it. Each answer is saved as it is tapped, with the same `{ "onHand", "expectedQuantity" }` guard. If a scan changed the count first, the item returns at the end with its new count. An item is shown as checked only after the Worker has saved it.

**Add item** creates an item from the dashboard. The form picks the item ID, so repeating a request whose response was lost adds it once.

### Scans that arrive late

An offline station uploads its scans later, each with its age. A scan made before the item's last count is journaled but does not change stock, because that count already included it; activity shows it as **Already in your count**. After a reboot the station knows only the least age a queued scan can have. If that cannot place the scan before the count, the Worker applies it and sets `countDoubtedAt`, so the item needs a check until someone counts it again. Stations on older firmware send no age, and their scans apply on arrival as before. Deploy the Worker before reflashing the station.

Two limits remain when a tag is unlinked or moved while scans are still queued. A scan the Worker has not seen applies to whichever item holds the tag when it arrives. A scan it already applied, whose response was lost, gets a 404 or 409 on retry: stock is right, but the station reports a failure.

## Shopping queue

Each queue line in `/api/snapshot` and MCP `shopping_queue_export` explains why the item is on the list:

- `quantity` and `targetQuantity`: the item is queued because it has `quantity` of `targetQuantity`. `quantityNeeded` is the difference.
- `lastChange`: the most recent applied inventory event (`delta`, `source`, `reason`, `createdAt`), or `null` once the item's history has passed the 90-day retention window.
- `countedAt` and `countStatus`: `counted` when the count was stated within the last 14 days, otherwise `needs_check`, including items that have never been counted and counts a late scan put in doubt.

The markdown export appends `(have 1 of 2; counted 2026-11-03)` or `(have 1 of 2; count needs a check)` to each checklist line. The JSON export contains the full queue lines.

MCP `pantry_snapshot` reads the inventory itself. It takes `search` (words in the name), `status` (`all`, `low`, `needs_check`), `limit` (100 by default), `offset`, and `activity` (how many recent changes to include, none by default). `summary` always covers the whole pantry; `matchedCount` and `nextOffset` say how much of the match one page holds.

## Local development

Requirements:

- Node.js 24.8 or newer.
- The pnpm version pinned by `packageManager` in `package.json`. Cloudflare CLI (`cf`) and the Cloudflare Vite plugin are installed by the project.

Install dependencies and create untracked local Worker credentials:

```bash
corepack enable
pnpm install --frozen-lockfile
cp .dev.vars.example .dev.vars
```

Replace the device token in `.dev.vars` with a high-entropy value. Apply the local D1 migration and seed the sample pantry before starting the development server:

```bash
pnpm db:migrate:local
pnpm db:seed:local
pnpm dev
```

`pnpm dev` starts Vite with the Cloudflare plugin through [Portless](https://github.com/vercel-labs/portless) (a dev dependency); its first run may ask for `sudo` to bind port 443 and trust a local certificate. Open `https://pantry-pulse.localhost`; the same server serves the dashboard and runs `/api`, `/health`, and `/mcp` in the Workers runtime. The dashboard uses shared sign-in. Inventory API calls require the dashboard session.

### Dashboard sign-in

Create a confidential web client for each environment in [Auth operator](https://auth.aranlucas.workers.dev/account/operator). Select authorization code, PKCE, `client_secret_basic` and scopes `openid profile email`. Register the exact redirect for each client.

| Environment | Redirect                                                                 |
| ----------- | ------------------------------------------------------------------------ |
| Local       | `https://pantry-pulse.localhost/api/auth/callback/sidequest`             |
| Worker      | `https://pantry-pulse.aranlucas.workers.dev/api/auth/callback/sidequest` |

Better Auth 1.7 uses the core social callback for generic OAuth. Logout is local and needs no post-logout URL. Set the following in local `.dev.vars` and as secrets on the deployed `pantry-pulse` Worker.

- `BETTER_AUTH_URL` is the matching browser origin without the path or trailing slash.
- `BETTER_AUTH_CLIENT_ID` and `BETTER_AUTH_CLIENT_SECRET` come from that environment's registration.
- Generate a separate `BETTER_AUTH_SECRET` per environment with `openssl rand -hex 32`.
- Set `DASHBOARD_ADMIN_SUBS` to comma-separated shared Auth user IDs (`sub`) for existing operators. An empty list blocks sign-in.

Apply migration 0004 before enabling sign-in. It adds Better Auth tables to D1. Inventory has no user keys and needs no mapping. Existing dashboard sessions must sign in again.

### Assistant access

Remove the old connector and add `https://pantry-pulse.aranlucas.workers.dev/mcp` using OAuth after the shared Auth resource is registered and the Worker is updated. The connector discovers Auth at `/.well-known/oauth-protected-resource/mcp`, registers dynamically and prompts for consent. Request `pantry:read` for snapshot and queue export, plus `pantry:write` for adjustments and item linking. Both paths check the same operator list. The audience is the exact configured Worker origin plus `/mcp`. A local connector needs its own resource registration.

The Cloudflare plugin and local D1 scripts share `.cloudflare/state/`, configured with `persistState` in `vite.config.ts`. The scripts pass `--persist-to .cloudflare/state` because `cf` resource commands otherwise use a machine-wide state directory.

For a deployed D1 database, review the migration and run the remote commands explicitly:

```bash
pnpm db:migrate:remote
```

Apply new migrations before deploying the Worker that uses them; migration 0005 adds columns that every inventory read needs. `pnpm db:seed:remote` adds the seven sample items, so run it only against an empty trial database.

The remote commands require `pnpm cf auth login` or a `CLOUDFLARE_API_TOKEN` and operate on the database UUID declared in `cloudflare.config.ts`. `cf` D1 commands default to remote resources; the local scripts explicitly pass `--local`. If you provision a different database, update its ID in both the config and the database scripts in `package.json`.

## Firmware

See the [ESP32 station guide](firmware/esp32-rfid/README.md) for wiring,
configuration, flashing, and scan recovery behavior. PlatformIO is required only
for firmware work.

## Checks and deployment

```bash
pnpm check
```

`pnpm check` generates Worker types, then runs formatting, linting, type checking,
`cf deploy --dry-run` (builds the application and validates the upload without
sending it), `pnpm test` and `pnpm test:e2e`. `pnpm test` runs the `client` (Node)
and `worker` (Workers runtime) Vitest projects. The generated Worker declarations
live in the ignored `.cloudflare/types/`.

`pnpm test:e2e` runs the Chromium suite. It is safe in a working checkout: the app
reads `e2e/.dev.vars.e2e` (dummy values, not `.dev.vars`) and a throwaway D1 database
in `.cloudflare/e2e-state`, which the `pantryDb` service in `e2e/pantry-db.ts` deletes,
migrates and seeds before each run. It never touches `.dev.vars` or `.cloudflare/state`.
On a fresh Linux installation, first run `pnpm exec e2e-web install chromium --with-deps`
to provision system libraries. On the hosted Ubuntu image, `e2e` downloads the pinned
Chromium headless shell when it prepares the test run.

To deploy, run `pnpm cf deploy`; it builds the Worker and dashboard into `.cloudflare/output/` and uploads them. `pnpm build` runs only the build step. Use `pnpm cf deploy`, not `pnpm deploy`, which is pnpm's built-in workspace command.

The project uses the [Cloudflare CLI](https://developers.cloudflare.com/cf/) and Cloudflare Vite plugin 2.0 beta. `cloudflare.config.ts` owns Worker settings and bindings; `vite.config.ts` configures development, bundling, and both Vitest projects. `cf` is currently in beta.

## Security and retention

See [SECURITY.md](SECURITY.md) for token scopes, credential handling, and private
vulnerability reporting.

The daily scheduled Worker task removes detailed inventory events after 90 days.
Compact tombstones remain to prevent late hardware retries from applying twice;
retain them when maintaining the database. `/health` checks the D1 binding.
