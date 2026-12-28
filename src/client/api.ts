import type { InventoryItem, LinkItemInput, PantrySnapshot } from "./types";
import { savedItemSchema, snapshotSchema } from "./snapshot";
import { z } from "zod";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const errorEnvelope = z
  .object({ message: z.unknown().optional(), error: z.unknown().optional() })
  .catch({ message: undefined, error: undefined });

const nestedErrorSchema = z
  .object({ message: z.unknown().optional(), code: z.string().nullable().catch(null) })
  .catch({ message: undefined, code: null });

const parsedJson = z.string().transform((text) => {
  try {
    return z.unknown().parse(JSON.parse(text));
  } catch {
    throw new ApiError("The pantry station returned invalid JSON.", 502);
  }
});

const ignoredResponse = z.unknown().transform(() => {});

type JsonRequestInit = Pick<RequestInit, "body" | "method">;

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  init: JsonRequestInit = {},
): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12_000);

  try {
    const headers = new Headers();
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
          ? "Sign in to access this pantry."
          : `Request failed (${response.status}).`;

      const message = z
        .string()
        .catch(fallback)
        .parse(body.message ?? nestedError.message ?? body.error);

      throw new ApiError(message, response.status, nestedError.code);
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
  return `web-${crypto.randomUUID()}`;
}

export async function signIn() {
  const result = await requestJson("/api/auth/sign-in/social", z.object({ url: z.url() }), {
    method: "POST",
    body: JSON.stringify({
      provider: "sidequest",
      callbackURL: "/",
      errorCallbackURL: "/?signin=failed",
      disableRedirect: true,
    }),
  });

  window.location.assign(result.url);
}

export function closeSession(): Promise<void> {
  return requestJson("/api/auth/sign-out", ignoredResponse, { method: "POST", body: "{}" });
}

export function fetchSnapshot(): Promise<PantrySnapshot> {
  return requestJson("/api/snapshot", snapshotSchema);
}

async function adjustItem(itemId: string, delta: number, eventId: string): Promise<void> {
  await requestJson(`/api/items/${encodeURIComponent(itemId)}/adjust`, ignoredResponse, {
    method: "POST",
    body: JSON.stringify({ delta, eventId, reason: "manual adjustment" }),
  });
}

/**
 * True when a write may have been applied even though no success arrived: the
 * connection failed (0), the request timed out (408), or the station or a proxy
 * failed (5xx, including 502 for an unreadable success body).
 */
export function isUncertainWrite(cause: unknown): boolean {
  return (
    cause instanceof ApiError && (cause.status === 0 || cause.status === 408 || cause.status >= 500)
  );
}

export type Adjuster = {
  adjust: (itemId: string, delta: number) => Promise<void>;
  settle: (snapshot: Pick<PantrySnapshot, "recentActivity">) => void;
};

/**
 * Overlapping +/- taps for the same item and delta share one request. After an
 * uncertain response, a retry reuses the event ID so the Worker can replay it.
 * A definite response or a snapshot showing the event retires that ID.
 */
export function createAdjuster(): Adjuster {
  const unconfirmed = new Map<string, string>();
  const inFlight = new Map<string, Promise<void>>();

  async function send(key: string, itemId: string, delta: number): Promise<void> {
    const eventId = unconfirmed.get(key) ?? createEventId();
    unconfirmed.set(key, eventId);

    try {
      await adjustItem(itemId, delta, eventId);
      unconfirmed.delete(key);
    } catch (cause) {
      if (!isUncertainWrite(cause)) {
        unconfirmed.delete(key);
      } else if (!unconfirmed.has(key)) {
        // A snapshot confirmed this write while we waited for the response.
        return;
      }

      throw cause;
    } finally {
      inFlight.delete(key);
    }
  }

  return {
    adjust(itemId, delta) {
      const key = JSON.stringify([itemId, delta]);
      const pending = inFlight.get(key);

      if (pending) {
        return pending;
      }

      const request = send(key, itemId, delta);
      inFlight.set(key, request);

      return request;
    },

    settle(snapshot) {
      const applied = new Set(snapshot.recentActivity.map((event) => event.eventId));

      for (const [key, eventId] of unconfirmed) {
        if (applied.has(eventId)) {
          unconfirmed.delete(key);
        }
      }
    },
  };
}

/** Undo the newest station scan. Repeating the request returns the first undo instead of a second one. */
export async function undoScan(eventId: string): Promise<void> {
  await requestJson(`/api/events/${encodeURIComponent(eventId)}/undo`, ignoredResponse, {
    method: "POST",
    body: "{}",
  });
}

export async function linkItem(itemId: string, input: LinkItemInput): Promise<void> {
  await requestJson(`/api/items/${encodeURIComponent(itemId)}/link`, ignoredResponse, {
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
 * Record the on-hand count someone stated while the dashboard showed `expected`.
 * Sends only the compare-and-set count, so it can never touch tag or catalog links.
 * Returns the item as saved.
 */
export async function recordCount(
  itemId: string,
  quantity: number,
  expected = quantity,
): Promise<InventoryItem> {
  const { item } = await requestJson(
    `/api/items/${encodeURIComponent(itemId)}/link`,
    savedItemSchema,
    {
      method: "POST",
      body: JSON.stringify({ onHand: quantity, expectedQuantity: expected }),
    },
  );

  return item;
}

export type NewItem = Pick<
  PantrySnapshot["items"][number],
  "id" | "name" | "unit" | "quantity" | "targetQuantity"
>;

/**
 * Add an item under a caller-chosen random ID, so repeating the request adds it once.
 * When an earlier attempt may have gone through, the pantry says what it added.
 */
export async function createItem(item: NewItem): Promise<void> {
  try {
    await requestJson("/api/items", ignoredResponse, {
      method: "POST",
      body: JSON.stringify(item),
    });
  } catch (cause) {
    const conflict = cause instanceof ApiError && cause.status === 409;

    if (!conflict && !isUncertainWrite(cause)) {
      throw cause;
    }

    const added = await fetchSnapshot().then(
      ({ items }) => items.find(({ id }) => id === item.id),
      () => null,
    );

    if (!added) {
      throw cause;
    }

    // The form may have been edited since the attempt that went through.
    if (
      added.name !== item.name ||
      added.unit !== item.unit ||
      added.quantity !== item.quantity ||
      added.targetQuantity !== item.targetQuantity
    ) {
      throw new ApiError(
        `An earlier try already added ${added.name}. Close this form to see it.`,
        409,
        "item_exists",
      );
    }
  }
}

export function isAuthError(cause: unknown): boolean {
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
}
