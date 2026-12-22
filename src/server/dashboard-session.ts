import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { z } from "zod";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { PantryError } from "./types";

const providerId = "sidequest";
const scopes = ["openid", "profile", "email"];
const browserTest = import.meta.env.DEV && import.meta.env.MODE === "e2e";

export const issuer = browserTest
  ? "http://127.0.0.1:4173/fixture"
  : "https://auth.aranlucas.workers.dev/api/auth";

const identity = z.object({
  iss: z.literal(issuer),
  sub: z.string().min(1),
  exp: z.number(),
});

const profileSchema = z.object({
  sub: z.string().min(1),
  email: z
    .string()
    .transform((value) => value.trim() || undefined)
    .nullish(),
  email_verified: z.boolean().optional(),
  name: z.string().nullish(),
});

export function adminSubjects(env: Cloudflare.Env) {
  return new Set(
    env.DASHBOARD_ADMIN_SUBS?.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export function dashboardAuth(env: Cloudflare.Env, withProvider: boolean) {
  const admins = adminSubjects(env);

  if (
    !admins.size ||
    !env.BETTER_AUTH_CLIENT_ID?.trim() ||
    !env.BETTER_AUTH_CLIENT_SECRET?.trim() ||
    !env.BETTER_AUTH_URL?.trim() ||
    !(env.BETTER_AUTH_SECRET?.trim().length >= 32)
  ) {
    throw new PantryError(
      "Configure Better Auth credentials, URL and DASHBOARD_ADMIN_SUBS",
      503,
      "dashboard_unconfigured",
    );
  }

  // Session reads and local logout need no network access to the issuer.
  const auth = betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    session: { expiresIn: 86400, disableSessionRefresh: true },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // Better Auth caches its schema check per instance, and Workers build one per
      // request, so it would re-read the whole D1 schema on every call. The
      // dashboard tests compare the migrations with the expected schema instead.
      database: { validateSchema: false, joins: true },
    },
    rateLimit: { enabled: !browserTest, storage: "database" },
    plugins: withProvider
      ? [
          genericOAuth({
            config: [
              {
                providerId,
                clientId: env.BETTER_AUTH_CLIENT_ID,
                clientSecret: env.BETTER_AUTH_CLIENT_SECRET,
                tokenEndpointAuth: { method: "client_secret_basic" },
                discoveryUrl: issuer + "/.well-known/openid-configuration",
                scopes,
                pkce: true,
                requireIdTokenVerification: true,
                disableProviderLogout: true,
                // genericOAuth verifies the ID token and nonce before invoking this hook.
                async getUserInfo(tokens) {
                  if (
                    !tokens.idToken ||
                    !tokens.accessToken ||
                    decodeProtectedHeader(tokens.idToken).alg !== "RS256" ||
                    !scopes.every((scope) => tokens.scopes?.includes(scope))
                  ) {
                    return null;
                  }

                  const result = identity.safeParse(decodeJwt(tokens.idToken));

                  if (!result.success || !admins.has(result.data.sub)) {
                    return null;
                  }

                  const { sub } = result.data;

                  const response = await fetch(issuer + "/oauth2/userinfo", {
                    headers: { Authorization: "Bearer " + tokens.accessToken },
                    redirect: "manual",
                  });

                  if (!response.ok) {
                    return null;
                  }

                  const profile = profileSchema.safeParse(await response.json());

                  if (!profile.success || profile.data.sub !== sub) {
                    return null;
                  }

                  const { email, email_verified, name } = profile.data;

                  return {
                    id: sub,
                    sub,
                    email: email ?? sub + "@users.sidequest.invalid",
                    emailVerified: Boolean(email && email_verified),
                    name: name ?? sub,
                  };
                },
              },
            ],
          }),
        ]
      : [],
  });

  return { auth, admins };
}

export async function hasDashboardSession(request: Request, env: Cloudflare.Env) {
  const { auth, admins } = dashboardAuth(env, false);
  const session = await auth.api.getSession({ headers: request.headers });

  if (!session) {
    return false;
  }

  if (request.method !== "GET" && request.headers.get("Origin") !== env.BETTER_AUTH_URL) {
    throw new PantryError("Invalid dashboard origin", 403, "forbidden");
  }

  const sub = await env.DB.prepare(
    "SELECT accountId FROM account WHERE userId = ? AND providerId = ?",
  )
    .bind(session.user.id, providerId)
    .first<string>("accountId");

  if (!sub || !admins.has(sub)) {
    throw new PantryError("This account cannot access the pantry", 403, "forbidden");
  }

  return true;
}
