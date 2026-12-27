# Pantry Pulse

[![CI](https://img.shields.io/github/actions/workflow/status/aranlucas/pantry-pulse/ci.yml?branch=main&label=CI)](https://github.com/aranlucas/pantry-pulse/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Scan RFID tags at the pantry to keep a household inventory and shopping list up to date. A React dashboard and an MCP interface share a private Cloudflare Worker backed by D1.

![A pantry shelf with labeled jars, grocery packages and a small tag reader.](docs/images/cover.jpg)

## Local development

Requires Node.js 24.8 or newer and the pnpm version pinned in `package.json`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm db:migrate:local
pnpm db:seed:local
pnpm dev
```

`pnpm dev` checks [.env.schema](.env.schema) with [Varlock](https://varlock.dev) and gets the development secrets from the `/pantry-pulse` folder of our Infisical, using a login in the macOS Keychain. Infisical must be reachable to start. Without access, set `NO_INFISICAL=true` and supply the values in an ignored `.env.local`, or copy `.dev.vars.example` to `.dev.vars`, which replaces the Infisical values.

Open `https://pantry-pulse.localhost`. The first run may ask for `sudo` so [Portless](https://github.com/vercel-labs/portless) can bind port 443 and trust a local certificate.

Run `pnpm check` for all checks. On a fresh Linux installation, first run `pnpm exec e2e-web install chromium --with-deps`. For the station's wiring, configuration, and flashing, see the [ESP32 guide](firmware/esp32-rfid/README.md).

## Sign-in and assistant access

In [Auth operator](https://auth.lucasarango.space/account/operator), create a confidential web client per environment with authorization code, PKCE, `client_secret_basic`, and scopes `openid profile email`. The redirect is `<origin>/api/auth/callback/sidequest`, where the origin is `https://pantry-pulse.localhost` or `https://pantry-pulse.aranlucas.workers.dev`. Set these in Infisical or `.env.local`, and as secrets on the deployed Worker:

- `BETTER_AUTH_URL`: the origin, without a path or trailing slash.
- `BETTER_AUTH_CLIENT_ID` and `BETTER_AUTH_CLIENT_SECRET`: from that environment's registration.
- `BETTER_AUTH_SECRET`: separate per environment (`openssl rand -hex 32`).
- `DASHBOARD_ADMIN_SUBS`: comma-separated shared Auth user IDs (`sub`). An empty list blocks sign-in.

For MCP, register the shared Auth resource, then add `https://pantry-pulse.aranlucas.workers.dev/mcp` as an OAuth connector. Request `pantry:read` for the snapshot and queue export, plus `pantry:write` for adjustments and item linking.

## Deployment

1. Sign in with `pnpm cf auth login` or set `CLOUDFLARE_API_TOKEN`. For a different database, update its ID in both `cloudflare.config.ts` and the `package.json` scripts.
2. Review new migrations and apply them with `pnpm db:migrate:remote` before deploying the Worker that uses them. Run `pnpm db:seed:remote` only against an empty trial database.
3. Deploy with `pnpm cf deploy`, not `pnpm deploy`, which is pnpm's built-in workspace command. Deploy the Worker before reflashing the station.

A daily task removes inventory events after 90 days. Keep the compact tombstones it leaves: they stop late hardware retries from applying twice. See [SECURITY.md](SECURITY.md) for token scopes, credential handling, and vulnerability reporting.
