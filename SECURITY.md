# Security policy

## Supported version

Security fixes are made on the latest `main` revision. This project is an
independent household deployment, not a hosted multi-tenant service.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting flow:

<https://github.com/aranlucas/pantry-pulse/security/advisories/new>

Include the affected route or component, the expected and observed behavior,
reproduction steps, and the impact. Do not include live tokens, Wi-Fi
credentials, inventory exports, or other household data in the report.

Please avoid opening a public issue until a fix is available. You can expect an
initial acknowledgement within seven days.

## Deployment responsibilities

Only the ESP32 uses a static bearer credential. Generate a unique high-entropy
`DEVICE_TOKEN`, store it as a Worker secret and in firmware configuration,
and rotate it on suspected disclosure. It only authorizes `POST /api/device/scans`.

The dashboard uses Better Auth with shared OIDC sign-in and PKCE. Only
`DASHBOARD_ADMIN_SUBS` members may sign in. Each inventory request checks
the D1 session and the linked shared user ID against the current list.
Cookie-authenticated writes require the configured origin. Sessions expire
after 24 hours. Locking revokes the local session across tabs and leaves
the shared sign-in intact. Remove an operator from the list to deny further
access immediately.

Dashboard ID tokens and MCP access tokens require RS256 and the exact issuer
`https://auth.aranlucas.workers.dev/api/auth`. Dashboard login requires an ID
token and nonce. UserInfo alone cannot create a session.

Each `/mcp` request requires an unexpired access token signed by shared Auth
for the configured MCP URL and a subject in `DASHBOARD_ADMIN_SUBS`.
`pantry:read` enables `pantry_snapshot` and `shopping_queue_export`.
Adding `pantry:write` enables `pantry_adjust` and `pantry_link_item`.
Clients discover OAuth through the Bearer challenge on a 401 response.

Keep `.dev.vars`, firmware `config.h`, Wi-Fi credentials, TLS material, and all
bearer tokens out of Git.
