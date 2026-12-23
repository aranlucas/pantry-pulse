## Scripts: native first

Before adding a script file (`scripts/`, `bin/`, `tools/`, root `*.sh|*.py|*.mjs`) or a package script that runs one, take the first rung that works:

1. A flag or subcommand of a tool the repo already uses (`<tool> --help`).
2. Declarative config for that tool (`vite.config.ts` for Vite and Vitest, `cloudflare.config.ts`, `oxfmt.config.ts`, `pnpm-workspace.yaml`).
3. A maintained plugin for that tool.
4. A one-line package.json script that calls a native command.
5. A test in the existing runner (Vitest), for anything that asserts.
6. A custom script, only for behavior specific to this repo. Its first comment names the native rung it couldn't use and why. It has a test in the existing runner, and the PR that adds it quotes that comment.

## Code: libraries first

Before hand-writing general-purpose code, use a well-maintained library: actively released, widely adopted, typed, and a fit for this stack. Reach for one already in the dependencies first. Write custom code for domain logic and for the glue no library covers. A PR that adds a dependency says why it was picked; a PR that hand-writes something a library covers names the library and why it didn't fit.

- API and inventory payload validation → `zod`.
- MCP tools and HTTP transport → `@modelcontextprotocol/server` with `agents/mcp/server` `createMcpHandler`.
- Inventory quantities and dates → JavaScript standard-library `Intl.NumberFormat` and `Intl.DateTimeFormat`.

## Tests: behavior first

- Before adding a test, name the behavior under test, a credible mistake the test would catch, and the independent basis for its expected result.
- Prefer small, fast, reliable tests whose failures identify the broken behavior. Use integration/E2E tests for interactions isolated tests cannot establish.
- Do not reproduce implementation logic in assertions or mocks.
- Protect contracts, not incidental internal structure.
- Distinguish temporary development scaffolding from checks worth maintaining.
- Never delete or weaken a failing test just to make the suite pass.

## Local verification

Run `pnpm check` before opening a PR. It generates Worker types, then runs format check, oxlint, `tsc`, `cf deploy --dry-run`, `pnpm test` (Vitest, `client` and `worker` projects) and `pnpm test:e2e` (headless Chromium). About 35 seconds on a warm machine (macOS, Node 26). It needs no secrets: e2e uses `e2e/.dev.vars.e2e` and `.cloudflare/e2e-state`, never `.dev.vars` or `.cloudflare/state`.

Not covered: the ESP32 firmware build (`cd firmware/esp32-rfid && cp config.example.h config.h && pio run`, needs PlatformIO), flashing, RFID hardware, real OAuth, and any remote Cloudflare resource.
