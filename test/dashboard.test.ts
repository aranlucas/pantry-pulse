import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { handleApi } from "@/server/http";

const origin = "https://example.test";
const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const callback = origin + "/api/auth/callback/aran-auth";
const snapshot = origin + "/api/snapshot";

const config = {
  ...env,
  DB: env.DB,
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_CLIENT_ID: "pantry",
  BETTER_AUTH_CLIENT_SECRET: "fixture",
  BETTER_AUTH_SECRET: crypto.randomUUID(),
  DASHBOARD_ADMIN_SUBS: "other, operator",
};

afterEach(() => vi.unstubAllGlobals());

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

// Drive the actual code exchange so a missing signature/claim check cannot
// be hidden by a mocked session or a pre-populated account row.
async function login(fault = "") {
  await env.DB.prepare("DELETE FROM rateLimit").run();
  const keys = await generateKeyPair("ES256");
  let nonce = "";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url === issuer + "/.well-known/openid-configuration") {
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        id_token_signing_alg_values_supported: ["ES256"],
      });
    }

    if (url === issuer + "/jwks") {
      return Response.json({ keys: [await exportJWK(keys.publicKey)] });
    }

    if (url !== issuer + "/token") {
      throw new Error("Unexpected endpoint");
    }

    const idToken = await new SignJWT({
      nonce: fault === "nonce" ? "incorrect" : nonce,
      email: "fixture@example.test",
      name: "Operator",
      email_verified: true,
    })
      .setProtectedHeader({ alg: "ES256" })
      .setSubject(fault === "sub" ? "stranger" : "operator")
      .setIssuer(fault === "issuer" ? "https://wrong.test" : issuer)
      .setAudience(fault === "audience" ? "wrong" : "pantry")
      .setIssuedAt()
      .setExpirationTime(fault === "expired" ? 1 : "5m")
      .sign(fault === "signature" ? (await generateKeyPair("ES256")).privateKey : keys.privateKey);

    return Response.json({
      access_token: "fixture",
      token_type: "Bearer",
      scope: fault === "scope" ? "openid" : "openid profile email",
      id_token: fault === "missing" ? undefined : idToken,
    });
  });

  const start = await handleApi(
    new Request(origin + "/api/auth/sign-in/social", {
      method: "POST",
      headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify({ provider: "aran-auth", callbackURL: "/", disableRedirect: true }),
    }),
    config,
  );

  expect(start.status).toBe(200);
  const url = new URL(z.object({ url: z.string() }).parse(await start.json()).url);
  expect(url.searchParams.get("redirect_uri")).toBe(callback);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("scope")?.split(" ").toSorted()).toEqual([
    "email",
    "openid",
    "profile",
  ]);
  nonce = z.string().min(1).parse(url.searchParams.get("nonce"));

  const response = await handleApi(
    new Request(callback + "?code=test&state=" + url.searchParams.get("state"), {
      headers: { Cookie: cookies(start) },
    }),
    config,
  );

  return cookies(response);
}

it.each(["issuer", "audience", "expired", "signature", "nonce", "scope", "missing", "sub"])(
  "rejects an invalid %s at sign-in",
  async (fault) => {
    const cookie = await login(fault);
    expect(cookie).not.toContain("session_token=");
    expect((await handleApi(new Request(snapshot, { headers: { cookie } }), config)).status).toBe(
      401,
    );
  },
);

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

it("never exchanges a machine credential for a browser session", async () => {
  const headers = { Authorization: "Bearer " + env.ADMIN_TOKEN };

  const result = await handleApi(
    new Request(origin + "/api/session", { method: "POST", headers }),
    config,
  );

  expect(result.status).toBe(404);
  expect(result.headers.has("set-cookie")).toBe(false);
  const unconfigured = { ...config, BETTER_AUTH_SECRET: "" };
  expect((await handleApi(new Request(snapshot), unconfigured)).status).toBe(503);
  expect((await handleApi(new Request(snapshot, { headers }), unconfigured)).status).toBe(200);
});
