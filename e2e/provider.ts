// Only mounted by the isolated Chromium dev server. The nonce travels as the
// fixture authorization code so each browser receives its own signed ID token.
import { text } from "node:stream/consumers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Plugin } from "vite";
import { e2eOrigin, fixtureIssuer as issuer } from "./state.ts";

export function fixtureProvider(): Plugin {
  return {
    name: "pantry-fixture",
    apply: "serve",
    async configureServer(server) {
      const keys = await generateKeyPair("RS256");
      server.middlewares.use("/fixture", (req, res) => {
        void (async () => {
          const url = new URL(req.url ?? "/", issuer);
          res.setHeader("Content-Type", "application/json");

          if (url.pathname === "/authorize") {
            const target = new URL("/api/auth/callback/sidequest", e2eOrigin);
            target.searchParams.set("state", url.searchParams.get("state") ?? "");
            target.searchParams.set("code", url.searchParams.get("nonce") ?? "");
            res.writeHead(302, { Location: target.href });
            res.end();
          } else if (url.pathname === "/oauth2/userinfo") {
            if (req.headers.authorization !== "Bearer test") {
              res.writeHead(401).end();

              return;
            }

            res.end(
              JSON.stringify({
                sub: "fixture",
                email: "sidequest@example.test",
                email_verified: true,
                name: "Test",
              }),
            );
          } else if (url.pathname === "/token") {
            const params = new URLSearchParams(await text(req));

            if (
              req.headers.authorization !== "Basic " + btoa("fixture:fixture") ||
              params.has("client_secret") ||
              params.has("client_id")
            ) {
              res.writeHead(401).end(JSON.stringify({ error: "invalid_client" }));

              return;
            }

            const nonce = params.get("code");

            const idToken = await new SignJWT({
              nonce,
            })
              .setProtectedHeader({ alg: "RS256" })
              .setSubject("fixture")
              .setIssuer(issuer)
              .setAudience("fixture")
              .setIssuedAt()
              .setExpirationTime("5m")
              .sign(keys.privateKey);

            res.end(
              JSON.stringify({
                id_token: idToken,
                access_token: "test",
                scope: "openid profile email",
                token_type: "Bearer",
              }),
            );
          } else if (url.pathname === "/mcp-token") {
            // An MCP access token for the local /mcp, for driving the tools by hand.
            const accessToken = await new SignJWT({
              client_id: "fixture",
              scope: url.searchParams.get("scope") ?? "pantry:read pantry:write",
            })
              .setProtectedHeader({ alg: "RS256", typ: "at+jwt" })
              .setSubject("fixture")
              .setIssuer(issuer)
              .setAudience(new URL("/mcp", e2eOrigin).href)
              .setIssuedAt()
              .setExpirationTime("1h")
              .sign(keys.privateKey);

            res.setHeader("Content-Type", "text/plain");
            res.end(accessToken);
          } else if (url.pathname === "/jwks") {
            res.end(JSON.stringify({ keys: [await exportJWK(keys.publicKey)] }));
          } else {
            res.end(
              JSON.stringify({
                issuer,
                authorization_endpoint: issuer + "/authorize",
                userinfo_endpoint: issuer + "/oauth2/userinfo",
                token_endpoint: issuer + "/token",
                jwks_uri: issuer + "/jwks",
                id_token_signing_alg_values_supported: ["RS256"],
              }),
            );
          }
        })().catch(() => {
          res.statusCode = 500;
          res.end();
        });
      });
    },
  };
}
