// `pnpm test:e2e` runs on fixed defaults. The verify skill sets E2E_DIR, so each run has its own
// variables and D1 state, and starts Vite through Portless, which sets PORT and PORTLESS_URL.
const { E2E_DIR, PORT, PORTLESS_URL } = process.env;

function settings() {
  if (E2E_DIR === undefined) {
    const origin = "http://127.0.0.1:4173";

    // Own directory, never the `.cloudflare/state` that `pnpm dev` uses.
    return { envDir: "e2e", persistPath: ".cloudflare/e2e-state", origin, loopback: origin };
  }

  if (!E2E_DIR || !PORT || !PORTLESS_URL) {
    throw new Error("E2E_DIR needs a directory, PORT and PORTLESS_URL: start Vite with Portless");
  }

  return {
    envDir: E2E_DIR,
    persistPath: `${E2E_DIR}/state`,
    origin: PORTLESS_URL,
    loopback: `http://127.0.0.1:${PORT}`,
  };
}

const { envDir, persistPath, origin, loopback } = settings();

export { envDir as e2eEnvDir, persistPath as e2ePersistPath };

/** Where the browser and MCP clients reach the app; BETTER_AUTH_URL must match it. */
export const e2eOrigin = origin;

/** The Worker calls this too, and workerd cannot resolve Portless names. */
export const fixtureIssuer = `${loopback}/fixture`;
