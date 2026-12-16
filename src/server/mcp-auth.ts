import { z } from "zod";
import { createMcpProtectedRequestHandler } from "@better-auth/mcp";
import { metadataResponse } from "@better-auth/oauth-provider";
import { parseAccessTokenAuthorization } from "better-auth/oauth2";
import { adminSubjects, issuer } from "./dashboard-session";
import { createPantryMcpHandler } from "./mcp";

export const metadataPath = "/.well-known/oauth-protected-resource/mcp";
const read = "pantry:read";
const write = "pantry:write";

function cors(response: Response, origin: string, methods: string) {
  const result = new Response(response.body, response);
  result.headers.set("Access-Control-Allow-Origin", origin);
  result.headers.set("Access-Control-Allow-Methods", methods);
  result.headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id",
  );
  result.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  result.headers.set("Cache-Control", "no-store");

  return result;
}

export async function handleMcp(request: Request, env: Cloudflare.Env, ctx: ExecutionContext) {
  const admins = adminSubjects(env);

  if (!env.BETTER_AUTH_URL || !admins.size) {
    return new Response("Configure BETTER_AUTH_URL and DASHBOARD_ADMIN_SUBS", { status: 503 });
  }

  const resource = new URL("/mcp", env.BETTER_AUTH_URL);
  const metadata = new URL(request.url).pathname === metadataPath;
  const origin = request.headers.get("Origin");

  if (!metadata && origin !== null && origin !== resource.origin) {
    return new Response("Origin not allowed", { status: 403 });
  }

  const methods = metadata ? "GET, HEAD, OPTIONS" : "GET, POST, DELETE, OPTIONS";
  const allowed = metadata ? "*" : resource.origin;

  if (request.method === "OPTIONS") {
    return cors(new Response(null, { status: 204 }), allowed, methods);
  }

  if (metadata) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return cors(
        new Response(null, { status: 405, headers: { Allow: methods } }),
        allowed,
        methods,
      );
    }

    const info = metadataResponse({
      resource: resource.href,
      resource_name: "Pantry Pulse",
      authorization_servers: [issuer],
      scopes_supported: [read, write],
      bearer_methods_supported: ["header"],
    });

    return cors(request.method === "HEAD" ? new Response(null, info) : info, allowed, methods);
  }

  const handler = createMcpProtectedRequestHandler(
    {
      issuer,
      audience: resource.href,
      jwksUrl: issuer + "/jwks",
      jwtVerifyOptions: {
        algorithms: ["RS256"],
        typ: "at+jwt",
        requiredClaims: ["sub", "client_id", "scope", "iat", "exp"],
      },
      requiredScopes: [read],
    },
    (verified, claims) => {
      const scope = z.string().safeParse(claims.scope);

      if (!claims.sub || !admins.has(claims.sub) || claims.cnf !== undefined || !scope.success) {
        return new Response("Forbidden", { status: 403 });
      }

      const access = scope.data.split(" ").includes(write) ? "write" : "read";

      return createPantryMcpHandler(env, access)(verified, env, ctx);
    },
  );

  const response = await handler(request);
  const challenge = response.headers.get("WWW-Authenticate");

  if (
    response.status === 401 &&
    challenge &&
    !challenge.includes('error="') &&
    parseAccessTokenAuthorization(request.headers.get("Authorization"))?.scheme === "Bearer"
  ) {
    response.headers.set("WWW-Authenticate", challenge + ', error="invalid_token"');
  }

  return cors(response, allowed, methods);
}
