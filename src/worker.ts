import { handleMcp, metadataPath } from "./server/mcp-auth";
import { handleApi } from "./server/http";

import { assertDatabaseHealthy, pruneInventoryEvents } from "./server/repository";

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'none'",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
].join("; ");

function secured(response: Response, includeCsp = false): Response {
  const result = new Response(response.body, response);
  result.headers.set("X-Content-Type-Options", "nosniff");
  result.headers.set("Referrer-Policy", "no-referrer");
  result.headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=()");
  result.headers.set("X-Frame-Options", "DENY");

  if (includeCsp) {
    result.headers.set("Content-Security-Policy", contentSecurityPolicy);
  }

  return result;
}

async function pruneAndReport(db: D1Database): Promise<void> {
  const { removed, tombstoneCount } = await pruneInventoryEvents(db);

  // oxlint-disable-next-line no-console
  console.info("inventory event retention", { removed, retentionDays: 90, tombstoneCount });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const startedAt = Date.now();
    const requestId = request.headers.get("CF-Ray") ?? crypto.randomUUID();
    const url = new URL(request.url);
    let response: Response;

    try {
      if (url.pathname === "/health") {
        try {
          await assertDatabaseHealthy(env.DB);
          response = Response.json({
            status: "ok",
            service: "pantry-pulse",
            time: new Date().toISOString(),
          });
        } catch (error) {
          // oxlint-disable-next-line no-console
          console.error("D1 health check failed", error);
          response = Response.json(
            { status: "unavailable", service: "pantry-pulse" },
            { status: 503 },
          );
        }
      } else if (url.pathname.startsWith("/api/")) {
        response = await handleApi(request, env);
      } else if (
        url.pathname === metadataPath ||
        url.pathname === "/mcp" ||
        url.pathname.startsWith("/mcp/")
      ) {
        response = await handleMcp(request, env, ctx);
      } else {
        response = secured(await env.ASSETS.fetch(request), true);
      }
    } catch (error) {
      // oxlint-disable-next-line no-console
      console.error("Unhandled Pantry Pulse request error", {
        requestId,
        pathname: url.pathname,
        error,
      });
      response = Response.json(
        { error: { code: "internal_error", message: "Unexpected server error" } },
        { status: 500 },
      );
    }

    response = secured(response);
    response.headers.set("X-Request-ID", requestId);
    // oxlint-disable-next-line no-console
    console.info("request", {
      requestId,
      method: request.method,
      pathname: url.pathname,
      status: response.status,
      durationMs: Date.now() - startedAt,
    });

    return response;
  },
  scheduled(_controller, env, ctx): void {
    ctx.waitUntil(pruneAndReport(env.DB));
  },
} satisfies ExportedHandler<Cloudflare.Env>;
