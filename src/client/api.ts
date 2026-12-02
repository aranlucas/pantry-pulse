import type { LinkItemInput, PantrySnapshot } from "./types";
import { snapshotSchema } from "./snapshot";
import { z } from "zod";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const errorEnvelope = z
  .object({ message: z.unknown().optional(), error: z.unknown().optional() })
  .catch({ message: undefined, error: undefined });

const nestedErrorSchema = z
  .object({ message: z.unknown().optional() })
  .catch({ message: undefined });

const parsedJson = z.string().transform((text) => {
  try {
    return z.unknown().parse(JSON.parse(text));
  } catch {
    throw new ApiError("The pantry station returned invalid JSON.", 502);
  }
});

const ignoredResponse = z.unknown().transform(() => {});

export type DashboardCredential = string | Headers;

export function tabHeaders(tabId: string): Headers {
  return new Headers({ "X-Pantry-Tab": tabId });
}

type JsonRequestInit = Pick<RequestInit, "body" | "method">;

async function requestJson<T>(
  credential: DashboardCredential,
  path: string,
  schema: z.ZodType<T>,
  init: JsonRequestInit = {},
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12_000);

  try {
    const headers = new Headers(
      credential instanceof Headers ? credential : { Authorization: `Bearer ${credential}` },
    );

    headers.set("Accept", "application/json");

    if (init.body) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetch(path, {
      ...init,
      signal: controller.signal,
      headers,
    });

    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      const body = errorEnvelope.parse(payload);
      const nestedError = nestedErrorSchema.parse(body.error);

      const fallback =
        response.status === 401 || response.status === 403
          ? "That token did not unlock this pantry."
          : `Request failed (${response.status}).`;

      const message = z
        .string()
        .catch(fallback)
        .parse(body.message ?? nestedError.message ?? body.error);

      throw new ApiError(message, response.status);
    }

    return schema.parse(parsedJson.parse(await response.text()));
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("The pantry station took too long to respond.", 408);
    }

    throw new ApiError(
      "Pantry Pulse could not reach the station. Check the connection and try again.",
      0,
    );
  } finally {
    window.clearTimeout(timeout);
  }
}

function createEventId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `web-${crypto.randomUUID()}`;
  }

  return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const sessionSchema = z.object({ tabId: z.uuidv4(), snapshot: snapshotSchema });

export function openSession(token: string) {
  return requestJson(token, "/api/session", sessionSchema, { method: "POST" });
}

export function closeSession(tabId: string): Promise<void> {
  return requestJson(tabHeaders(tabId), "/api/session", ignoredResponse, { method: "DELETE" });
}

export function fetchSnapshot(credential: DashboardCredential): Promise<PantrySnapshot> {
  return requestJson(credential, "/api/snapshot", snapshotSchema);
}

export async function adjustItem(
  credential: DashboardCredential,
  itemId: string,
  delta: number,
): Promise<void> {
  await requestJson(
    credential,
    `/api/items/${encodeURIComponent(itemId)}/adjust`,
    ignoredResponse,
    {
      method: "POST",
      body: JSON.stringify({
        delta,
        eventId: createEventId(),
        reason: "manual adjustment",
      }),
    },
  );
}

export async function linkItem(
  credential: DashboardCredential,
  itemId: string,
  input: LinkItemInput,
): Promise<void> {
  await requestJson(credential, `/api/items/${encodeURIComponent(itemId)}/link`, ignoredResponse, {
    method: "POST",
    body: JSON.stringify({
      rfidUid: input.rfidUid,
      name: input.name,
      unit: input.unit || null,
      onHand: input.onHand,
      expectedQuantity: input.expectedQuantity,
      target: input.target,
      catalogProvider: input.catalogProvider || null,
      providerItemId: input.providerItemId || null,
    }),
  });
}

/**
 * Record that the displayed on-hand count is correct without changing stock.
 * Sends only the compare-and-set count, so it can never touch tag or catalog links.
 */
export async function confirmCount(
  credential: DashboardCredential,
  itemId: string,
  quantity: number,
): Promise<void> {
  await requestJson(credential, `/api/items/${encodeURIComponent(itemId)}/link`, ignoredResponse, {
    method: "POST",
    body: JSON.stringify({ onHand: quantity, expectedQuantity: quantity }),
  });
}

export function isAuthError(cause: unknown): boolean {
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
}
