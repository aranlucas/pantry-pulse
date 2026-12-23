import { z } from "zod";

import { dashboardAuth, hasDashboardSession } from "./dashboard-session";
import { hasDeviceAccess } from "./auth";
import {
  applyAdjustment,
  applyScan,
  createItem,
  getSnapshot,
  linkItem,
  undoScan,
} from "./repository";
import {
  adjustInventorySchema,
  createItemSchema,
  dashboardLinkItemSchema,
  deviceScanSchema,
  eventIdSchema,
  itemIdSchema,
} from "./schemas";
import { PantryError } from "./types";

const maxBodyBytes = 16 * 1024;

function json<T>(data: T, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");

  return new Response(JSON.stringify(data), { status, headers });
}

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const contentType = request.headers.get("Content-Type") ?? "";

  if (!contentType.toLowerCase().includes("application/json")) {
    throw new PantryError(
      "Expected an application/json request body",
      415,
      "unsupported_media_type",
    );
  }

  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);

  if (declaredLength > maxBodyBytes) {
    throw new PantryError("Request body is too large", 413, "body_too_large");
  }

  if (!request.body) {
    throw new PantryError("Request body is not valid JSON", 400, "invalid_json");
  }

  const chunks: Uint8Array[] = [];
  let received = 0;

  // Breaking out of `for await` cancels the stream, so oversized bodies stop reading.
  for await (const value of request.body) {
    if (!(value instanceof Uint8Array)) {
      throw new PantryError("Request body is not valid JSON", 400, "invalid_json");
    }

    received += value.byteLength;

    if (received > maxBodyBytes) {
      throw new PantryError("Request body is too large", 413, "body_too_large");
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const payload = (() => {
    try {
      return z.unknown().parse(JSON.parse(new TextDecoder().decode(bytes)));
    } catch {
      throw new PantryError("Request body is not valid JSON", 400, "invalid_json");
    }
  })();

  return schema.parse(payload);
}

interface ApiProblem {
  message: string;
  status: number;
  code: string;
}

const validationIssueSchema = z
  .object({
    message: z.string().optional(),
    path: z.array(z.union([z.string(), z.number(), z.symbol()])).optional(),
  })
  .catch({});

const validationErrorSchema = z.object({ issues: z.array(z.unknown()) });

function issue(cause: unknown): ApiProblem {
  if (cause instanceof PantryError) {
    return { message: cause.message, status: cause.status, code: cause.code };
  }

  const validation = validationErrorSchema.safeParse(cause);

  if (validation.success) {
    const first = validationIssueSchema.parse(validation.data.issues[0]);
    const field = first.path?.length ? `${first.path.join(".")}: ` : "";

    return {
      message: `${field}${first.message ?? "Request validation failed"}`,
      status: 422,
      code: "validation_error",
    };
  }

  // oxlint-disable-next-line no-console
  console.error("Unhandled Pantry Pulse API error", cause);

  return { message: "Unexpected server error", status: 500, code: "internal_error" };
}

function unauthorized(): Response {
  return json(
    { error: { code: "unauthorized", message: "A valid bearer token is required" } },
    401,
    { "WWW-Authenticate": 'Bearer realm="pantry-pulse"' },
  );
}

function decodedItemId(encoded: string): string {
  try {
    return itemIdSchema.parse(decodeURIComponent(encoded));
  } catch (error) {
    if (error instanceof URIError) {
      throw new PantryError("Item path is not valid URL encoding", 400, "invalid_path");
    }

    throw error;
  }
}

function decodedEventId(encoded: string): string {
  try {
    return eventIdSchema.parse(decodeURIComponent(encoded));
  } catch (error) {
    if (error instanceof URIError) {
      throw new PantryError("Event path is not valid URL encoding", 400, "invalid_path");
    }

    throw error;
  }
}

async function route(request: Request, env: Cloudflare.Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/$/, "") || "/";

  if (pathname === "/api/device/scans" && request.method === "POST") {
    if (!(await hasDeviceAccess(request, env))) {
      return unauthorized();
    }

    const attemptLimit = await env.DEVICE_ATTEMPT_RATE_LIMIT.limit({ key: env.DEVICE_ID });

    if (!attemptLimit.success) {
      throw new PantryError("Device scan rate limit exceeded", 429, "rate_limited");
    }

    const input = await body(request, deviceScanSchema);

    const result = await applyScan(
      env.DB,
      {
        eventId: input.eventId,
        rfidUid: input.tagUid,
        delta: input.mode === "restock" ? input.amount : -input.amount,
        source: "device",
        reason: `RFID ${input.mode}`,
        deviceId: env.DEVICE_ID,
        ...(input.ageMs !== undefined && {
          age: { ms: input.ageMs, isMinimum: input.ageIsMinimum },
        }),
      },
      async () => {
        const writeLimit = await env.DEVICE_RATE_LIMIT.limit({ key: env.DEVICE_ID });

        if (!writeLimit.success) {
          throw new PantryError("Device scan rate limit exceeded", 429, "rate_limited");
        }
      },
    );

    return json(result, result.idempotentReplay ? 200 : 201);
  }

  if (pathname.startsWith("/api/auth/")) {
    const login =
      pathname === "/api/auth/sign-in/social" || pathname === "/api/auth/callback/sidequest";

    if (!login && pathname !== "/api/auth/sign-out") {
      return new Response(null, { status: 404 });
    }

    return dashboardAuth(env, login).auth.handler(request);
  }

  if (!(await hasDashboardSession(request, env))) {
    return json({ error: { code: "unauthorized", message: "Sign in to access the pantry" } }, 401);
  }

  if (pathname === "/api/snapshot" && request.method === "GET") {
    return json(await getSnapshot(env.DB));
  }

  if (pathname === "/api/items" && request.method === "POST") {
    const input = await body(request, createItemSchema);

    return json({ item: await createItem(env.DB, input) }, 201);
  }

  const adjustmentId = /^\/api\/items\/([^/]+)\/adjust$/.exec(pathname)?.[1];

  if (adjustmentId !== undefined && request.method === "POST") {
    const itemId = decodedItemId(adjustmentId);
    const input = await body(request, adjustInventorySchema);

    return json(
      await applyAdjustment(env.DB, {
        ...input,
        itemId,
        source: "admin",
      }),
    );
  }

  const undoId = /^\/api\/events\/([^/]+)\/undo$/.exec(pathname)?.[1];

  if (undoId !== undefined && request.method === "POST") {
    const result = await undoScan(env.DB, decodedEventId(undoId));

    return json(result, result.idempotentReplay ? 200 : 201);
  }

  const linkId = /^\/api\/items\/([^/]+)\/link$/.exec(pathname)?.[1];

  if (linkId !== undefined && request.method === "POST") {
    const itemId = decodedItemId(linkId);
    const input = await body(request, dashboardLinkItemSchema);

    return json({
      item: await linkItem(env.DB, itemId, {
        ...input,
        quantity: input.onHand,
        targetQuantity: input.target,
      }),
    });
  }

  return json({ error: { code: "not_found", message: "API route not found" } }, 404);
}

export async function handleApi(request: Request, env: Cloudflare.Env): Promise<Response> {
  try {
    return await route(request, env);
  } catch (error) {
    const problem = issue(error);

    return json({ error: { code: problem.code, message: problem.message } }, problem.status);
  }
}
