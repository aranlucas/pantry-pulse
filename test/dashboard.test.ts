import { env } from "cloudflare:test";
import { getMigrations } from "better-auth/db/migration";
import { afterEach, expect, it, vi } from "vitest";
import { handleApi } from "@/server/http";
import { dashboardAuth } from "@/server/dashboard-session";
import { login, config } from "./login";

const origin = config.BETTER_AUTH_URL;
const snapshot = origin + "/api/snapshot";

afterEach(() => vi.unstubAllGlobals());

it.each([
  "ES256",
  "discovery",
  "issuer",
  "audience",
  "expired",
  "signature",
  "nonce",
  "scope",
  "missing",
  "mismatch",
  "sub",
])("rejects an invalid %s at sign-in", async (fault) => {
  const cookie = await login(fault);
  expect(cookie).not.toContain("session_token=");
  expect((await handleApi(new Request(snapshot, { headers: { cookie } }), config)).status).toBe(
    401,
  );
});

it("checks membership on every session read and revokes on logout", async () => {
  const cookie = await login();

  const read = (subs: string) =>
    handleApi(new Request(snapshot, { headers: { cookie } }), {
      ...config,
      DASHBOARD_ADMIN_SUBS: subs,
    });

  expect((await read("operator")).status).toBe(200);
  expect((await read("stranger")).status).toBe(403);
  expect((await read(" , ")).status).toBe(503);

  const logout = await handleApi(
    new Request(origin + "/api/auth/sign-out", {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: "{}",
    }),
    config,
  );

  expect(logout.status).toBe(200);
  expect((await read("operator")).status).toBe(401);
});

it("rejects expired sessions and cross-origin dashboard writes", async () => {
  const cookie = await login();

  const write = await handleApi(
    new Request(origin + "/api/items", {
      method: "POST",
      headers: { cookie, origin: "https://wrong.test" },
    }),
    config,
  );

  expect(write.status).toBe(403);
  await env.DB.prepare("UPDATE session SET expiresAt = ?").bind(new Date(0).toISOString()).run();
  expect((await handleApi(new Request(snapshot, { headers: { cookie } }), config)).status).toBe(
    401,
  );
});

it("rejects retired admin credentials even with stale bindings", async () => {
  const stale = { ...config, ADMIN_TOKEN: "retired" };
  const headers = { Authorization: "Bearer retired" };
  expect((await handleApi(new Request(snapshot, { headers }), stale)).status).toBe(401);

  const result = await handleApi(
    new Request(origin + "/api/session", { method: "POST", headers }),
    config,
  );

  expect(result.status).toBe(401);
  expect(result.headers.has("set-cookie")).toBe(false);
  const unconfigured = { ...stale, BETTER_AUTH_SECRET: "" };
  expect((await handleApi(new Request(snapshot), unconfigured)).status).toBe(503);
  expect((await handleApi(new Request(snapshot, { headers }), unconfigured)).status).toBe(503);
});

it("accepts an allowed subject without an email", async () => {
  expect(await login("no email")).toContain("session_token=");
});

it("rejects body credentials at the mock token endpoint", async () => {
  await login();

  const response = await fetch("https://auth.aranlucas.workers.dev/api/auth/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: "pantry", client_secret: "fixture" }),
  });

  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ error: "invalid_client" });
});

// The Worker turns off Better Auth's per-request schema check, so an upgrade that
// needs new tables or columns has to fail here instead of at sign-in.
it("has every table and column Better Auth expects", async () => {
  const { auth } = dashboardAuth(config, true);
  const { toBeCreated, toBeAdded } = await getMigrations(auth.options);

  expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] });
});
