import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { e2eEnvDir, e2ePersistPath, fixtureIssuer } from "./e2e/state.ts";
import { fixtureProvider } from "./e2e/provider.ts";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Browser-side tests run in Node; everything else runs in the Workers runtime.
const clientTests = ["test/client-*.test.{ts,tsx}"];

export default defineConfig(({ mode }) => ({
  // e2e reads e2e/.dev.vars.e2e, never the developer's .dev.vars, and its own D1 state.
  envDir: mode === "e2e" ? e2eEnvDir : undefined,
  define: mode === "e2e" ? { "import.meta.env.FIXTURE_ISSUER": JSON.stringify(fixtureIssuer) } : {},
  resolve: { tsconfigPaths: true },
  plugins: [
    mode === "e2e" && fixtureProvider(),
    react(),
    // Tests get the Worker runtime from cloudflareTest below, not the dev/build plugin.
    !process.env.VITEST &&
      cloudflare({
        persistState: { path: mode === "e2e" ? e2ePersistPath : ".cloudflare/state" },
        // Runs that start together can pick the same inspector port, and one would die.
        inspectorPort: mode === "e2e" ? false : undefined,
      }),
  ],
  server: {
    host: "127.0.0.1",
  },
  test: {
    projects: [
      {
        extends: false,
        resolve: { tsconfigPaths: true },
        plugins: [react()],
        test: {
          name: "client",
          environment: "node",
          include: clientTests,
        },
      },
      {
        extends: false,
        resolve: { tsconfigPaths: true },
        plugins: [
          cloudflareTest(async () => ({
            config: true,
            miniflare: {
              bindings: {
                BETTER_AUTH_URL: "https://example.test",
                BETTER_AUTH_CLIENT_ID: "fixture",
                BETTER_AUTH_CLIENT_SECRET: "fixture",
                BETTER_AUTH_SECRET: "test-only-fixture-at-least-32-characters",
                DASHBOARD_ADMIN_SUBS: "operator",
                DEVICE_ID: "test-station",
                DEVICE_TOKEN: "test-device-token-with-enough-entropy",
                TEST_MIGRATIONS: await readD1Migrations("./migrations"),
              },
            },
          })),
        ],
        test: {
          name: "worker",
          include: ["test/**/*.test.{ts,tsx}"],
          exclude: clientTests,
          setupFiles: ["./test/setup.ts"],
        },
      },
    ],
  },
}));
