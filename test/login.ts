import { env } from "cloudflare:test";
import { expect, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import { handleApi } from "@/server/http";

const origin = "https://example.test";
const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const callback = origin + "/api/auth/callback/sidequest";

export const config = {
  ...env,
  DB: env.DB,
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_CLIENT_ID: "pantry",
  BETTER_AUTH_CLIENT_SECRET: "fixture",
  BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
  DASHBOARD_ADMIN_SUBS: "other, operator",
};

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

// Drive the actual code exchange so a missing signature/claim check cannot
// be hidden by a mocked session or a pre-populated account row.
export async function login(fault = "") {
  await env.DB.prepare("DELETE FROM rateLimit").run();
  const alg = fault === "ES256" ? "ES256" : "RS256";
  const keys = await generateKeyPair(alg);
  let nonce = "";
  let profileRequested = false;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url === issuer + "/.well-known/openid-configuration") {
      return Response.json({
        issuer: fault === "discovery" ? "https://wrong.test" : issuer,
        authorization_endpoint: issuer + "/authorize",
        userinfo_endpoint: issuer + "/oauth2/userinfo",
        token_endpoint: issuer + "/token",
        jwks_uri: issuer + "/jwks",
        id_token_signing_alg_values_supported: [alg],
      });
    }

    if (url === issuer + "/jwks") {
      return Response.json({ keys: [await exportJWK(keys.publicKey)] });
    }

    if (url === issuer + "/oauth2/userinfo") {
      profileRequested = true;

      if (new Request(input, init).headers.get("authorization") !== "Bearer fixture") {
        return new Response(null, { status: 401 });
      }

      return Response.json({
        sub: fault === "mismatch" ? "other" : "operator",
        email: fault === "no email" ? undefined : "fixture@example.test",
        name: "Operator",
        email_verified: true,
      });
    }

    if (url !== issuer + "/token") {
      throw new Error("Unexpected endpoint");
    }

    const request = new Request(input, init);
    const params = new URLSearchParams(await request.text());

    if (
      request.headers.get("authorization") !== "Basic " + btoa("pantry:fixture") ||
      params.has("client_secret") ||
      params.has("client_id")
    ) {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }

    const idToken = await new SignJWT({
      nonce: fault === "nonce" ? "incorrect" : nonce,
    })
      .setProtectedHeader({ alg })
      .setSubject(fault === "sub" ? "stranger" : "operator")
      .setIssuer(fault === "issuer" || fault === "discovery" ? "https://wrong.test" : issuer)
      .setAudience(fault === "audience" ? "wrong" : "pantry")
      .setIssuedAt()
      .setExpirationTime(fault === "expired" ? 1 : "5m")
      .sign(fault === "signature" ? (await generateKeyPair(alg)).privateKey : keys.privateKey);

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
      body: JSON.stringify({ provider: "sidequest", callbackURL: "/", disableRedirect: true }),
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

  expect(profileRequested).toBe(["", "mismatch", "no email"].includes(fault));

  return cookies(response);
}
