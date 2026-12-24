# Project rules

- Run `pnpm check` before opening a PR. It needs no secrets: e2e uses `e2e/.dev.vars.e2e` and `.cloudflare/e2e-state`, never `.dev.vars` or `.cloudflare/state`.
- It does not cover the ESP32 firmware build (`cd firmware/esp32-rfid && cp config.example.h config.h && pio run`, needs PlatformIO), flashing, RFID hardware, real OAuth, or any remote Cloudflare resource.
- `cf` D1 commands default to remote resources; local ones need `--local --persist-to .cloudflare/state`. Running `pnpm db:migrate:remote` is the owner's decision, not part of any check.
- Before adding a script file or a package script that runs one, use an existing tool's flag or config, a maintained plugin, a one-line native command, or a test in the existing runner. A custom script is the last resort: its first comment names the native option it couldn't use and why, it has a test, and the PR quotes that comment.
- Prefer a well-maintained library, starting with existing dependencies, over hand-written general-purpose code. A PR says why it adds a dependency, or names the library it passed over and why.
- A new test needs a specific behavior, a credible mistake it catches, and an independently justified expected result. Test contracts, not internal structure, and don't repeat implementation logic in assertions or mocks. Never delete or weaken a failing test to make the suite pass.
