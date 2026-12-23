import { login } from "./login";
import { handleMcp } from "@/server/mcp-auth";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { z } from "zod";

import { SELF, env, createExecutionContext } from "cloudflare:test";
import { assert, afterEach, vi, beforeEach, describe, expect, it } from "vitest";
import { handleApi } from "@/server/http";
import { applyAdjustment, getItem, linkItem, pruneInventoryEvents } from "@/server/repository";
import type { snapshotQuerySchema } from "@/server/schemas";
import { pantrySnapshotSchema } from "@/shared/pantry";

const dashboardSession = "session";
let cookie: string;
const deviceToken = "test-device-token-with-enough-entropy";
const issuer = "https://auth.aranlucas.workers.dev/api/auth";
const resource = "https://example.test/mcp";
let keys: CryptoKeyPair;
let ecKeys: CryptoKeyPair;
let mcpReadToken: string;
let mcpWriteToken: string;

async function sign(fault = "", scope = "pantry:read") {
  const alg = fault === "algorithm" ? "ES256" : "RS256";

  return new SignJWT({ client_id: "test", scope })
    .setProtectedHeader({ alg, typ: "at+jwt", kid: alg })
    .setSubject(fault === "subject" ? "other" : "operator")
    .setAudience(fault === "audience" ? "https://other.test" : resource)
    .setIssuer(fault === "issuer" ? "https://other.test" : issuer)
    .setIssuedAt()
    .setExpirationTime(fault === "expiry" ? 1 : "5m")
    .sign(
      fault === "signature"
        ? (await generateKeyPair(alg)).privateKey
        : (alg === "ES256" ? ecKeys : keys).privateKey,
    );
}

afterEach(() => vi.unstubAllGlobals());

type CountRow = { count: number };

type TestHeaders = { Cookie: string; Origin: string } | { Authorization: string };

function authorization(token: string): TestHeaders {
  if (token === dashboardSession) {
    return { Cookie: cookie, Origin: "https://example.test" };
  }

  return { Authorization: `Bearer ${token}` };
}

async function seedItems(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM inventory_events"),
    env.DB.prepare("DELETE FROM items"),
    env.DB.prepare(
      `INSERT INTO items
          (id, name, unit, quantity, target_quantity, rfid_uid)
         VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind("itm-coffee", "Coffee beans", "bag", 1, 2, "A1B2C3D4"),
    env.DB.prepare(
      `INSERT INTO items
          (id, name, unit, quantity, target_quantity)
         VALUES (?, ?, ?, ?, ?)`,
    ).bind("itm-oats", "Rolled oats", "canister", 2, 2),
  ]);
}

function postJson<T>(path: string, token: string, data: T): Promise<Response> {
  return SELF.fetch(`https://example.test${path}`, {
    method: "POST",
    headers: {
      ...authorization(token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
}

function mcpRequest<T>(
  method: string,
  params: T,
  id: number,
  token = mcpWriteToken,
): Promise<Response> {
  return handleMcp(
    new Request(resource, {
      method: "POST",
      headers: {
        ...authorization(token),
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Host: "example.test",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
    env,
    createExecutionContext(),
  );
}

const jsonValueSchema = z.json();

type JsonValue = z.infer<typeof jsonValueSchema>;

function mcpAdjust(id: number): Promise<Response> {
  return mcpRequest(
    "tools/call",
    {
      name: "pantry_adjust",
      arguments: { itemId: "itm-coffee", eventId: "evt-mcp-adjust", delta: 2 },
    },
    id,
  );
}

async function mcpJson(response: Response): Promise<JsonValue> {
  if (response.headers.get("Content-Type")?.includes("application/json")) {
    return z.json().parse(await response.json());
  }

  const data = (await response.text())
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice(6);

  if (!data) {
    throw new Error("MCP response did not contain an SSE data event");
  }

  return z.json().parse(JSON.parse(data));
}

async function snapshotQueueLine(itemId: string) {
  const response = await SELF.fetch("https://example.test/api/snapshot", {
    headers: authorization(dashboardSession),
  });

  expect(response.status).toBe(200);
  const snapshot = pantrySnapshotSchema.parse(await response.json());

  return snapshot.shoppingQueue.find((line) => line.itemId === itemId);
}

const queueExportSchema = z.object({
  result: z.object({
    structuredContent: z.object({ itemCount: z.number(), text: z.string() }),
  }),
});

async function exportQueue(format: "markdown" | "json", id: number) {
  const response = await mcpRequest(
    "tools/call",
    { name: "shopping_queue_export", arguments: { format } },
    id,
    mcpReadToken,
  );

  return queueExportSchema.parse(await mcpJson(response)).result.structuredContent;
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

type LateScan = { mode: "restock" | "consume"; ageMs?: number; ageIsMinimum?: boolean };

type SnapshotQuery = z.infer<typeof snapshotQuerySchema>;

const hour = 60 * 60 * 1000;

async function countedHoursAgo(hours: number, quantity: number): Promise<string> {
  const countedAt = daysAgo(hours / 24);
  await env.DB.prepare(
    "UPDATE items SET quantity = ?, target_quantity = 5, counted_at = ? WHERE id = 'itm-coffee'",
  )
    .bind(quantity, countedAt)
    .run();

  return countedAt;
}

function lateScan(eventId: string, scan: LateScan): Promise<Response> {
  return postJson("/api/device/scans", deviceToken, { eventId, tagUid: "A1B2C3D4", ...scan });
}

async function latestActivity() {
  const response = await SELF.fetch("https://example.test/api/snapshot", {
    headers: authorization(dashboardSession),
  });

  return pantrySnapshotSchema.parse(await response.json()).recentActivity[0];
}

async function latestActivityList() {
  const response = await SELF.fetch("https://example.test/api/snapshot", {
    headers: authorization(dashboardSession),
  });

  return pantrySnapshotSchema.parse(await response.json()).recentActivity;
}

function consume(eventId: string): Promise<Response> {
  return lateScan(eventId, { mode: "consume" });
}

function undo(eventId: string, token = dashboardSession): Promise<Response> {
  return postJson(`/api/events/${eventId}/undo`, token, {});
}

async function reversals() {
  return (
    await env.DB.prepare(
      "SELECT id, item_id, delta, source, reverts_event_id FROM inventory_events WHERE reverts_event_id IS NOT NULL",
    ).all()
  ).results;
}

async function undoableEventIds(): Promise<string[]> {
  return (await latestActivityList()).filter((event) => event.undoable).map((e) => e.eventId);
}

async function querySnapshot(args: Partial<SnapshotQuery>, id: number) {
  const response = await mcpRequest(
    "tools/call",
    { name: "pantry_snapshot", arguments: args },
    id,
    mcpReadToken,
  );

  return z
    .object({
      result: z.object({
        structuredContent: z.looseObject({
          matchedCount: z.number(),
          nextOffset: z.number().optional(),
          items: z.array(z.looseObject({ id: z.string() })),
        }),
      }),
    })
    .parse(await mcpJson(response)).result.structuredContent;
}

const itemIds = (view: Awaited<ReturnType<typeof querySnapshot>>) =>
  view.items.map((item) => item.id);

// Hold one repository command immediately before its D1 transaction, while other
// commands continue against the same real test database.
function pausedBatch(db: D1Database) {
  let entered!: () => void;
  let release!: () => void;

  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });

  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });

  // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
  const paused: D1Database = {
    prepare: db.prepare.bind(db),
    exec: db.exec.bind(db),
    withSession: db.withSession.bind(db),
    dump: db.dump.bind(db),
    async batch<T>(statements: D1PreparedStatement[]) {
      entered();
      await resumed;

      return db.batch<T>(statements);
    },
  };

  return { db: paused, ready, release };
}

describe("Pantry Pulse Worker", () => {
  beforeEach(async () => {
    keys ??= await generateKeyPair("RS256");
    ecKeys ??= await generateKeyPair("ES256");
    await seedItems();
    cookie = await login();
    const jwk = await exportJWK(keys.publicKey);
    const ec = await exportJWK(ecKeys.publicKey);
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      if ((input instanceof Request ? input.url : String(input)) !== issuer + "/jwks") {
        throw new Error("Unexpected JWKS endpoint");
      }

      return Promise.resolve(
        Response.json({
          keys: [
            { ...jwk, kid: "RS256", alg: "RS256" },
            { ...ec, kid: "ES256", alg: "ES256" },
          ],
        }),
      );
    });
    mcpReadToken = await sign();
    mcpWriteToken = await sign("", "pantry:read pantry:write");
  });

  it.each(["issuer", "audience", "expiry", "signature", "algorithm"])(
    "rejects MCP %s",
    async (fault) => {
      expect((await mcpRequest("tools/list", {}, 1, await sign(fault))).status).toBe(401);
    },
  );

  it("checks MCP subject and read scope", async () => {
    expect((await mcpRequest("tools/list", {}, 1, await sign("subject"))).status).toBe(403);
    expect((await mcpRequest("tools/list", {}, 1, await sign("", "openid"))).status).toBe(403);
  });

  it("publishes MCP metadata and CORS headers", async () => {
    const metadata = await SELF.fetch(
      "https://example.test/.well-known/oauth-protected-resource/mcp",
    );

    expect(await metadata.json()).toMatchObject({
      resource,
      authorization_servers: [issuer],
      scopes_supported: ["pantry:read", "pantry:write"],
    });

    const preflight = await SELF.fetch(resource, {
      method: "OPTIONS",
      headers: { Origin: "https://example.test" },
    });

    for (const header of [
      "Authorization",
      "Content-Type",
      "MCP-Protocol-Version",
      "Mcp-Session-Id",
    ]) {
      expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain(header);
    }
  });

  it("keeps health public and inventory private", async () => {
    const health = await SELF.fetch("https://example.test/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", service: "pantry-pulse" });

    const denied = await SELF.fetch("https://example.test/api/snapshot");
    expect(denied.status).toBe(401);

    const allowed = await SELF.fetch("https://example.test/api/snapshot", {
      headers: authorization(dashboardSession),
    });

    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({
      summary: { itemCount: 2, lowStockCount: 1, unitsNeeded: 1 },
      shoppingQueue: [{ itemId: "itm-coffee", quantityNeeded: 1 }],
    });
  });

  it("rejects an event ID reused for a different operation", async () => {
    const eventId = "evt-conflict-01";
    expect(
      (
        await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
          eventId,
          delta: 1,
          reason: "first",
        })
      ).status,
    ).toBe(200);

    const conflict = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
      eventId,
      delta: 2,
      reason: "second",
    });

    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "event_id_conflict" } });
  });

  it("serializes concurrent retries without double-applying inventory", async () => {
    const payload = { eventId: "evt-concurrent-01", delta: 1, reason: "concurrent retry" };

    const responses = await Promise.all([
      postJson("/api/items/itm-coffee/adjust", dashboardSession, payload),
      postJson("/api/items/itm-coffee/adjust", dashboardSession, payload),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(
      bodies.filter(
        (entry) => z.object({ idempotentReplay: z.boolean() }).parse(entry).idempotentReplay,
      ),
    ).toHaveLength(1);
    expect(
      await env.DB.prepare("SELECT quantity FROM items WHERE id = 'itm-coffee'").first(),
    ).toMatchObject({ quantity: 2 });
  });

  it("preserves idempotency after detailed events are compacted", async () => {
    const payload = { eventId: "evt-archived-001", delta: 1, reason: "old accepted scan" };
    const first = await postJson("/api/items/itm-coffee/adjust", dashboardSession, payload);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      eventId: payload.eventId,
      idempotentReplay: false,
      item: { quantity: 2 },
    });
    await env.DB.prepare(
      "UPDATE inventory_events SET created_at = '2020-01-01T00:00:00.000Z'",
    ).run();

    expect(await pruneInventoryEvents(env.DB, 90)).toEqual({ removed: 1, tombstoneCount: 1 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
    ).toMatchObject({ count: 0 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM event_tombstones").first(),
    ).toMatchObject({ count: 1 });

    const retry = await postJson("/api/items/itm-coffee/adjust", dashboardSession, payload);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ idempotentReplay: true, item: { quantity: 2 } });
  });

  it("rejects one of two conflicting concurrent uses of an event ID", async () => {
    const eventId = "evt-concurrent-conflict";

    const responses = await Promise.all([
      postJson("/api/items/itm-coffee/adjust", dashboardSession, {
        eventId,
        delta: 1,
        reason: "choice one",
      }),
      postJson("/api/items/itm-coffee/adjust", dashboardSession, {
        eventId,
        delta: 2,
        reason: "choice two",
      }),
    ]);

    expect(
      responses.map((response) => response.status).toSorted((left, right) => left - right),
    ).toEqual([200, 409]);

    const stored = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM inventory_events WHERE id = ?",
    )
      .bind(eventId)
      .first<CountRow>();

    expect(stored?.count).toBe(1);
  });

  it("uses a separate device token and normalizes RFID scans", async () => {
    const denied = await postJson("/api/device/scans", dashboardSession, {
      eventId: "evt-device-001",
      tagUid: "a1:b2:c3:d4",
      mode: "consume",
    });

    expect(denied.status).toBe(401);

    const scan = await postJson("/api/device/scans", deviceToken, {
      eventId: "evt-device-001",
      tagUid: "a1:b2:c3:d4",
      mode: "consume",
    });

    expect(scan.status).toBe(201);
    expect(await scan.json()).toMatchObject({ item: { id: "itm-coffee", quantity: 0 } });

    const snapshot = await SELF.fetch("https://example.test/api/snapshot", {
      headers: authorization(dashboardSession),
    });

    expect(await snapshot.json()).toMatchObject({
      recentActivity: [{ itemId: "itm-coffee", rfidUid: "A1B2C3D4" }],
    });
  });

  it("replays buffered consumes without suppressing a second scan of the same tag", async () => {
    await env.DB.prepare("UPDATE items SET quantity = 2 WHERE id = 'itm-coffee'").run();

    const scan = { tagUid: "A1B2C3D4", mode: "consume" };

    const consumeWithRetry = async (eventId: string, quantity: number) => {
      const payload = { ...scan, eventId };
      const first = await postJson("/api/device/scans", deviceToken, payload);
      expect(first.status).toBe(201);
      expect(await first.json()).toMatchObject({
        eventId,
        idempotentReplay: false,
        item: { quantity },
      });

      // The station retries the queued event after losing its acknowledgement.
      const retry = await postJson("/api/device/scans", deviceToken, payload);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        eventId,
        idempotentReplay: true,
        item: { quantity },
      });
    };

    await consumeWithRetry("evt-buffered-001", 1);
    await consumeWithRetry("evt-buffered-002", 0);

    expect(await env.DB.prepare("SELECT id FROM inventory_events ORDER BY id").all()).toMatchObject(
      {
        results: [{ id: "evt-buffered-001" }, { id: "evt-buffered-002" }],
      },
    );
  });

  it("reserves the successful-write quota for new linked scan events", async () => {
    let attemptCalls = 0;
    let writeCalls = 0;

    const fakeEnv = {
      ...env,
      ASSETS: env.ASSETS,
      DB: env.DB,
      DEVICE_ATTEMPT_RATE_LIMIT: {
        limit: () => {
          attemptCalls += 1;

          return Promise.resolve({ success: true });
        },
      },
      DEVICE_ID: "pantry-station-1",
      DEVICE_RATE_LIMIT: {
        limit: () => {
          writeCalls += 1;

          return Promise.resolve({ success: true });
        },
      },
      DEVICE_TOKEN: deviceToken,
    } satisfies Cloudflare.Env;

    const deviceRequest = <T>(payload: T) =>
      new Request("https://example.test/api/device/scans", {
        method: "POST",
        headers: {
          ...authorization(deviceToken),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

    expect((await handleApi(deviceRequest({ nope: true }), fakeEnv)).status).toBe(422);
    expect(
      (
        await handleApi(
          deviceRequest({
            eventId: "evt-unknown-tag",
            tagUid: "FFFFFFFF",
            mode: "restock",
          }),
          fakeEnv,
        )
      ).status,
    ).toBe(404);
    expect(writeCalls).toBe(0);

    const scan = {
      eventId: "evt-quota-replay",
      tagUid: "A1B2C3D4",
      mode: "restock",
    };

    const first = await handleApi(deviceRequest(scan), fakeEnv);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ idempotentReplay: false, item: { quantity: 2 } });

    const retry = await handleApi(deviceRequest(scan), fakeEnv);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ idempotentReplay: true, item: { quantity: 2 } });
    expect(attemptCalls).toBe(4);
    expect(writeCalls).toBe(1);
    expect(await env.DB.prepare("SELECT id FROM inventory_events").all()).toMatchObject({
      results: [{ id: scan.eventId }],
    });
  });

  it("requires provider references to be linked as an open pair", async () => {
    const incomplete = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      catalogProvider: "example-grocery",
    });

    expect(incomplete.status).toBe(422);
    expect(await incomplete.json()).toMatchObject({ error: { code: "incomplete_catalog_link" } });

    const linked = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      name: "House coffee",
      unit: "bag",
      onHand: 4,
      target: 5,
      catalogProvider: "example-grocery",
      providerItemId: "opaque-123",
    });

    expect(linked.status).toBe(200);
    expect(await linked.json()).toMatchObject({
      item: {
        name: "House coffee",
        quantity: 4,
        targetQuantity: 5,
        catalogProvider: "example-grocery",
        providerItemId: "opaque-123",
      },
    });
    expect(
      await env.DB.prepare("SELECT delta, reason FROM inventory_events").first(),
    ).toMatchObject({ delta: 3, reason: "dashboard setup" });
  });

  it("preserves an intervening RFID decrement and unrelated metadata when linking", async () => {
    const paused = pausedBatch(env.DB);
    const pending = linkItem(paused.db, "itm-coffee", { name: "House coffee" });
    await paused.ready;

    try {
      await applyAdjustment(env.DB, {
        eventId: "evt-link-race-device",
        itemId: "itm-coffee",
        delta: -1,
        source: "device",
        reason: "RFID consume",
        deviceId: "test-station",
      });
      await linkItem(env.DB, "itm-coffee", { unit: "jar", targetQuantity: 7 });
    } finally {
      paused.release();
    }

    expect(await pending).toMatchObject({
      name: "House coffee",
      quantity: 0,
      unit: "jar",
      targetQuantity: 7,
    });
    expect(await env.DB.prepare("SELECT delta, source FROM inventory_events").all()).toMatchObject({
      results: [{ delta: -1, source: "device" }],
    });
  });

  it("rejects a stock correction overtaken by a device adjustment without partial edits", async () => {
    const paused = pausedBatch(env.DB);
    const pending = linkItem(paused.db, "itm-coffee", { name: "Stale name", quantity: 4 });

    const settled = Promise.allSettled([pending]);

    await paused.ready;

    try {
      await applyAdjustment(env.DB, {
        eventId: "evt-correction-race",
        itemId: "itm-coffee",
        delta: -1,
        source: "device",
        reason: "RFID consume",
      });
    } finally {
      paused.release();
    }

    expect(await settled).toMatchObject([
      {
        status: "rejected",
        reason: {
          status: 409,
          code: "inventory_conflict",
        },
      },
    ]);
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({
      name: "Coffee beans",
      quantity: 0,
    });
    expect(await env.DB.prepare("SELECT delta, source FROM inventory_events").all()).toMatchObject({
      results: [{ delta: -1, source: "device" }],
    });
  });

  it("rejects a stale dashboard count even if the device changed it before the request", async () => {
    const scan = await postJson("/api/device/scans", deviceToken, {
      eventId: "evt-dashboard-stale-count",
      tagUid: "A1B2C3D4",
      mode: "consume",
    });

    expect(scan.status).toBe(201);

    const correction = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      name: "Stale edit",
      onHand: 4,
      expectedQuantity: 1,
    });

    expect(correction.status).toBe(409);
    expect(await correction.json()).toMatchObject({ error: { code: "inventory_conflict" } });
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({
      name: "Coffee beans",
      quantity: 0,
    });
    expect(await env.DB.prepare("SELECT delta FROM inventory_events").all()).toMatchObject({
      results: [{ delta: -1 }],
    });
  });

  it("returns one success and one conflict for dashboard corrections from the same count", async () => {
    const responses = await Promise.all([
      postJson("/api/items/itm-coffee/link", dashboardSession, { onHand: 3, expectedQuantity: 1 }),
      postJson("/api/items/itm-coffee/link", dashboardSession, { onHand: 4, expectedQuantity: 1 }),
    ]);

    expect(
      responses.map((response) => response.status).toSorted((left, right) => left - right),
    ).toEqual([200, 409]);
    const item = await getItem(env.DB, "itm-coffee");
    expect([3, 4]).toContain(item?.quantity);
    assert(item);
    expect(await env.DB.prepare("SELECT delta FROM inventory_events").all()).toMatchObject({
      results: [{ delta: item.quantity - 1 }],
    });
  });

  it("journals large absolute corrections while limiting relative adjustments", async () => {
    const raised = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      onHand: 100_000,
      expectedQuantity: 1,
    });

    expect(raised.status).toBe(200);
    expect(await raised.json()).toMatchObject({ item: { quantity: 100_000 } });

    const lowered = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      onHand: 0,
      expectedQuantity: 100_000,
    });

    expect(lowered.status).toBe(200);
    expect(await lowered.json()).toMatchObject({ item: { quantity: 0 } });
    const journal = await env.DB.prepare("SELECT delta FROM inventory_events ORDER BY delta").all();

    expect(journal.results).toEqual([{ delta: -100_000 }, { delta: 99_999 }]);

    const oversized = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
      eventId: "evt-oversized-adjustment",
      delta: 1001,
    });

    expect(oversized.status).toBe(422);
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 0 });
  });

  it("rolls back the correction journal when linking an already-used RFID tag", async () => {
    const response = await postJson("/api/items/itm-oats/link", dashboardSession, {
      rfidUid: "A1B2C3D4",
      onHand: 4,
      expectedQuantity: 2,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "tag_in_use" } });
    expect(await getItem(env.DB, "itm-oats")).toMatchObject({ quantity: 2, rfidUid: null });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
    ).toMatchObject({ count: 0 });
  });

  it("does not recreate catalog references cleared during an unrelated metadata patch", async () => {
    await linkItem(env.DB, "itm-coffee", { catalogProvider: "grocer", providerItemId: "sku-1" });
    const paused = pausedBatch(env.DB);
    const pending = linkItem(paused.db, "itm-coffee", { rfidUid: "DEADBEEF" });
    await paused.ready;

    try {
      await linkItem(env.DB, "itm-coffee", { catalogProvider: null, providerItemId: null });
    } finally {
      paused.release();
    }

    expect(await pending).toMatchObject({
      rfidUid: "DEADBEEF",
      catalogProvider: null,
      providerItemId: null,
      quantity: 1,
    });
  });

  it("validates partial catalog edits against the pair at commit time", async () => {
    await linkItem(env.DB, "itm-coffee", { catalogProvider: "grocer", providerItemId: "sku-1" });
    const paused = pausedBatch(env.DB);

    const pending = linkItem(paused.db, "itm-coffee", {
      catalogProvider: "new-grocer",
      quantity: 3,
    });

    const settled = Promise.allSettled([pending]);

    await paused.ready;

    try {
      await linkItem(env.DB, "itm-coffee", { catalogProvider: null, providerItemId: null });
    } finally {
      paused.release();
    }

    expect(await settled).toMatchObject([
      {
        status: "rejected",
        reason: {
          status: 422,
          code: "incomplete_catalog_link",
        },
      },
    ]);
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({
      catalogProvider: null,
      providerItemId: null,
      quantity: 1,
    });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
    ).toMatchObject({ count: 0 });
  });

  it("links and clears metadata through MCP without changing stock or its journal", async () => {
    const linked = await mcpRequest(
      "tools/call",
      {
        name: "pantry_link_item",
        arguments: { itemId: "itm-coffee", catalogProvider: "grocer", providerItemId: "sku-1" },
      },
      10,
    );

    expect(linked.status).toBe(200);
    expect(await mcpJson(linked)).toMatchObject({
      result: {
        structuredContent: {
          item: {
            quantity: 1,
            catalogProvider: "grocer",
            providerItemId: "sku-1",
          },
        },
      },
    });

    const incomplete = await mcpRequest(
      "tools/call",
      {
        name: "pantry_link_item",
        arguments: { itemId: "itm-coffee", catalogProvider: null },
      },
      11,
    );

    expect(await mcpJson(incomplete)).toMatchObject({ result: { isError: true } });

    const cleared = await mcpRequest(
      "tools/call",
      {
        name: "pantry_link_item",
        arguments: { itemId: "itm-coffee", catalogProvider: null, providerItemId: null },
      },
      12,
    );

    expect(await mcpJson(cleared)).toMatchObject({
      result: {
        structuredContent: {
          item: {
            quantity: 1,
            catalogProvider: null,
            providerItemId: null,
          },
        },
      },
    });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
    ).toMatchObject({ count: 0 });
  });

  it("refuses an MCP link call that changes nothing", async () => {
    const before = await getItem(env.DB, "itm-coffee");

    const response = await mcpRequest(
      "tools/call",
      { name: "pantry_link_item", arguments: { itemId: "itm-coffee" } },
      13,
    );

    const body = await mcpJson(response);

    expect(body).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(body)).toContain("At least one link field");
    expect(await getItem(env.DB, "itm-coffee")).toEqual(before);
  });

  it.each([
    ["no fields", {}],
    ["only a count guard", { expectedQuantity: 1 }],
  ])("refuses a dashboard link request with %s", async (_name, empty) => {
    const before = await getItem(env.DB, "itm-coffee");
    const response = await postJson("/api/items/itm-coffee/link", dashboardSession, empty);

    expect(response.status).toBe(422);
    expect(await getItem(env.DB, "itm-coffee")).toEqual(before);
  });

  it("applies an MCP adjustment once, journals it as mcp, and replays safely", async () => {
    expect(await mcpJson(await mcpAdjust(20))).toMatchObject({
      result: { structuredContent: { item: { quantity: 3 }, idempotentReplay: false } },
    });
    expect(await mcpJson(await mcpAdjust(21))).toMatchObject({
      result: { structuredContent: { item: { quantity: 3 }, idempotentReplay: true } },
    });
    expect(
      await env.DB.prepare("SELECT id, delta, source FROM inventory_events").all(),
    ).toMatchObject({ results: [{ id: "evt-mcp-adjust", delta: 2, source: "mcp" }] });
  });

  it("reports an MCP adjustment below zero as a tool error and leaves stock alone", async () => {
    const response = await mcpRequest(
      "tools/call",
      {
        name: "pantry_adjust",
        arguments: { itemId: "itm-coffee", eventId: "evt-mcp-below", delta: -2 },
      },
      22,
    );

    expect(await mcpJson(response)).toMatchObject({
      result: {
        isError: true,
        content: [{ text: "Inventory cannot be adjusted below zero" }],
      },
    });
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
    ).toMatchObject({ count: 0 });
  });

  it("challenges MCP requests without credentials", async () => {
    const response = await SELF.fetch("https://example.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="https://example.test/.well-known/oauth-protected-resource/mcp"',
    );
    expect(response.headers.get("Access-Control-Expose-Headers")).toContain("WWW-Authenticate");
  });

  it.each([
    ["legacy read", "test-mcp-read-token-with-enough-entropy"],
    ["legacy write", "test-mcp-write-token-with-enough-entropy"],
    ["device", deviceToken],
  ])("identifies a rejected %s token in the MCP challenge", async (_kind, token) => {
    const response = await mcpRequest("tools/list", {}, 99, token);

    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate");
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('error="invalid_token"');
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("keeps write tools unavailable to a read-only MCP client", async () => {
    const response = await mcpRequest(
      "tools/call",
      {
        name: "pantry_adjust",
        arguments: { itemId: "itm-coffee", eventId: "evt-read-denied", delta: 1 },
      },
      1,
      mcpReadToken,
    );

    expect(response.status).toBe(200);
    expect(await mcpJson(response)).toMatchObject({ error: { code: -32602 } });
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1 });
  });

  it("publishes annotated MCP tools and executes pantry reads", async () => {
    const initialized = await mcpRequest(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pantry-pulse-tests", version: "1.0.0" },
      },
      1,
    );

    expect(initialized.status).toBe(200);

    const listed = await mcpRequest("tools/list", {}, 2);
    expect(listed.status).toBe(200);

    const listPayload = z
      .object({
        result: z.object({
          tools: z.array(
            z.object({
              name: z.string(),
              annotations: z.record(z.string(), z.boolean()).optional(),
            }),
          ),
        }),
      })
      .parse(await mcpJson(listed));

    expect(listPayload.result.tools.map((tool) => tool.name)).toEqual([
      "pantry_snapshot",
      "shopping_queue_export",
      "pantry_adjust",
      "pantry_link_item",
    ]);
    expect(listPayload.result.tools[0]?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });

    const snapshot = await mcpRequest("tools/call", { name: "pantry_snapshot", arguments: {} }, 3);
    expect(snapshot.status).toBe(200);

    const snapshotPayload = z
      .object({
        result: z.object({
          structuredContent: z.object({
            summary: z.object({ itemCount: z.number() }),
          }),
        }),
      })
      .parse(await mcpJson(snapshot));

    expect(snapshotPayload.result.structuredContent.summary.itemCount).toBe(2);

    const readOnlyList = await mcpRequest("tools/list", {}, 4, mcpReadToken);

    const readOnlyPayload = z
      .object({
        result: z.object({
          tools: z.array(
            z.object({
              name: z.string(),
            }),
          ),
        }),
      })
      .parse(await mcpJson(readOnlyList));

    expect(readOnlyPayload.result.tools.map((tool) => tool.name)).toEqual([
      "pantry_snapshot",
      "shopping_queue_export",
    ]);
    expect(readOnlyList.headers.get("Access-Control-Allow-Origin")).toBe("https://example.test");

    const foreignOrigin = await SELF.fetch("https://example.test/mcp", {
      method: "POST",
      headers: {
        ...authorization(mcpReadToken),
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        Host: "example.test",
        Origin: "https://malicious.example",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }),
    });

    expect(foreignOrigin.status).toBe(403);
  });

  it("rejects malformed item paths and streamed bodies over the cap", async () => {
    const malformed = await postJson("/api/items/%E0%A4%A/adjust", dashboardSession, {
      eventId: "evt-bad-path-01",
      delta: 1,
      reason: "bad path",
    });

    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: "invalid_path" } });

    const oversized = await SELF.fetch("https://example.test/api/items", {
      method: "POST",
      headers: {
        ...authorization(dashboardSession),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "x".repeat(17 * 1024) }),
    });

    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error: { code: "body_too_large" } });
  });

  it("explains each queued item with its count, target, and latest station change", async () => {
    expect(await snapshotQueueLine("itm-coffee")).toEqual({
      itemId: "itm-coffee",
      name: "Coffee beans",
      unit: "bag",
      quantityNeeded: 1,
      quantity: 1,
      targetQuantity: 2,
      catalogProvider: null,
      providerItemId: null,
      countedAt: null,
      countDoubtedAt: null,
      countStatus: "needs_check",
      lastChange: null,
    });

    const scan = await postJson("/api/device/scans", deviceToken, {
      eventId: "station-queue-reason-01",
      tagUid: "a1:b2:c3:d4",
      mode: "consume",
    });

    expect(scan.status).toBe(201);

    expect(await snapshotQueueLine("itm-coffee")).toMatchObject({
      quantity: 0,
      targetQuantity: 2,
      quantityNeeded: 2,
      countStatus: "needs_check",
      lastChange: { delta: -1, source: "device", reason: "RFID consume" },
    });
    expect(await snapshotQueueLine("itm-oats")).toBeUndefined();
  });

  it("reports only the newest applied change for a queued item", async () => {
    // Sequential on purpose: the second change must be the newer one.
    const first = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
      eventId: "evt-reason-first",
      delta: -1,
      reason: "evt-reason-first",
    });

    expect(first.status).toBe(200);

    const second = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
      eventId: "evt-reason-second",
      delta: 1,
      reason: "evt-reason-second",
    });

    expect(second.status).toBe(200);

    expect((await snapshotQueueLine("itm-coffee"))?.lastChange).toMatchObject({
      delta: 1,
      source: "admin",
      reason: "evt-reason-second",
    });
  });

  it("confirms an unchanged count without touching stock or the journal", async () => {
    const confirmed = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      onHand: 1,
      expectedQuantity: 1,
    });

    expect(confirmed.status).toBe(200);

    const { item } = z
      .object({ item: z.object({ quantity: z.number(), countedAt: z.string() }) })
      .parse(await confirmed.json());

    expect(item.quantity).toBe(1);
    expect(Date.now() - Date.parse(item.countedAt)).toBeLessThan(60_000);

    expect(await snapshotQueueLine("itm-coffee")).toMatchObject({
      quantity: 1,
      countedAt: item.countedAt,
      countStatus: "counted",
    });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first<CountRow>(),
    ).toEqual({ count: 0 });
  });

  it("rejects a stale count confirmation without recording it", async () => {
    const stale = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      onHand: 3,
      expectedQuantity: 3,
    });

    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "inventory_conflict" } });
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1, countedAt: null });
  });

  it("records a count for absolute corrections but not for relative adjustments", async () => {
    const adjusted = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
      eventId: "evt-relative-not-count",
      delta: -1,
      reason: "manual adjustment",
    });

    expect(adjusted.status).toBe(200);
    expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 0, countedAt: null });

    const corrected = await postJson("/api/items/itm-coffee/link", dashboardSession, {
      onHand: 1,
      expectedQuantity: 0,
    });

    expect(corrected.status).toBe(200);
    expect((await getItem(env.DB, "itm-coffee"))?.countedAt).toEqual(expect.any(String));
  });

  it.each([
    [13, "counted"],
    [15, "needs_check"],
  ] as const)("treats a count from %s days ago as %s", async (age, status) => {
    await env.DB.prepare("UPDATE items SET counted_at = ? WHERE id = 'itm-coffee'")
      .bind(daysAgo(age))
      .run();

    expect((await snapshotQueueLine("itm-coffee"))?.countStatus).toBe(status);
  });

  it("records the initial count of a created item", async () => {
    const created = await postJson("/api/items", dashboardSession, {
      id: "itm-flour",
      name: "Flour",
      unit: "bag",
      quantity: 0,
      targetQuantity: 1,
    });

    expect(created.status).toBe(201);
    expect(await snapshotQueueLine("itm-flour")).toMatchObject({
      quantity: 0,
      targetQuantity: 1,
      countStatus: "counted",
      lastChange: null,
    });
  });

  describe("scans that sync after a count", () => {
    // Someone counted 3 on the shelf two hours ago.
    it.each([
      ["a consume made before the count", "consume", { ageMs: 3 * hour }, 3, "counted"],
      ["a restock made before the count", "restock", { ageMs: 3 * hour }, 3, "counted"],
      ["a consume made after the count", "consume", { ageMs: hour }, 2, "counted"],
      ["a restock made after the count", "restock", { ageMs: hour }, 4, "counted"],
      [
        "an undated consume from before a reboot that predates the count",
        "consume",
        { ageMs: 3 * hour, ageIsMinimum: true },
        3,
        "counted",
      ],
      [
        "an undated consume that may be on either side of the count",
        "consume",
        { ageMs: hour, ageIsMinimum: true },
        2,
        "needs_check",
      ],
      ["a consume from a station that sends no age", "consume", {}, 2, "counted"],
      ["an age beyond any clock", "consume", { ageMs: 1e300 }, 3, "counted"],
    ] as const)("settles %s once", async (_name, mode, age, quantity, status) => {
      await countedHoursAgo(2, 3);

      const first = await lateScan("evt-late-scan-01", { mode, ...age });
      expect(first.status).toBe(201);
      expect(await first.json()).toMatchObject({ idempotentReplay: false, item: { quantity } });

      const retry = await lateScan("evt-late-scan-01", { mode, ...age });
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ idempotentReplay: true, item: { quantity } });

      expect(await snapshotQueueLine("itm-coffee")).toMatchObject({
        quantity,
        countStatus: status,
      });
    });

    it("shows an already counted scan at its real time without blaming it for low stock", async () => {
      await countedHoursAgo(2, 3);
      expect((await lateScan("evt-late-shown", { mode: "consume", ageMs: 3 * hour })).status).toBe(
        201,
      );

      const activity = await latestActivity();
      expect(activity).toMatchObject({ eventId: "evt-late-shown", alreadyCounted: true });
      expect(Date.now() - Date.parse(activity?.occurredAt ?? "")).toBeGreaterThanOrEqual(3 * hour);
      expect((await snapshotQueueLine("itm-coffee"))?.lastChange).toBeNull();
    });

    it.each([
      ["counted", "counted_at"],
      ["never counted", "NULL"],
    ])("keeps an undated consume that %s stock cannot cover", async (_name, countedAt) => {
      await countedHoursAgo(2, 0);
      await env.DB.prepare(
        `UPDATE items SET counted_at = ${countedAt} WHERE id = 'itm-coffee'`,
      ).run();

      const scan = await lateScan("evt-late-empty", {
        mode: "consume",
        ageMs: hour,
        ageIsMinimum: true,
      });

      expect(scan.status).toBe(201);
      expect(await scan.json()).toMatchObject({ item: { quantity: 0 } });
      expect((await snapshotQueueLine("itm-coffee"))?.countStatus).toBe("needs_check");
      expect(await latestActivity()).toMatchObject({ alreadyCounted: true });
    });

    it("still separates later scans from the count, and a new count clears the doubt", async () => {
      const countedAt = await countedHoursAgo(2, 3);
      const undated: LateScan = { mode: "consume", ageMs: hour, ageIsMinimum: true };
      expect((await lateScan("evt-late-doubt", undated)).status).toBe(201);
      expect((await lateScan("evt-late-older", { mode: "consume", ageMs: 3 * hour })).status).toBe(
        201,
      );
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 2, countedAt });

      const recount = await postJson("/api/items/itm-coffee/link", dashboardSession, {
        onHand: 2,
        expectedQuantity: 2,
      });

      expect(recount.status).toBe(200);
      expect(await snapshotQueueLine("itm-coffee")).toMatchObject({
        countDoubtedAt: null,
        countStatus: "counted",
      });
    });

    it("respects a count that commits while the scan is being recorded", async () => {
      await countedHoursAgo(2, 3);
      let batches = 0;

      // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
      const countFirst: D1Database = {
        prepare: env.DB.prepare.bind(env.DB),
        exec: env.DB.exec.bind(env.DB),
        withSession: env.DB.withSession.bind(env.DB),
        dump: env.DB.dump.bind(env.DB),
        async batch<T>(statements: D1PreparedStatement[]) {
          batches += 1;

          // The scan has read the item; the count lands before its write.
          if (batches === 2) {
            await linkItem(env.DB, "itm-coffee", { quantity: 2, expectedQuantity: 3 });
          }

          return env.DB.batch<T>(statements);
        },
      };

      await applyAdjustment(countFirst, {
        eventId: "evt-late-race",
        itemId: "itm-coffee",
        delta: -1,
        source: "device",
        reason: "RFID consume",
        age: { ms: hour, isMinimum: false },
      });

      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 2 });
    });
  });

  describe("undoing the last station scan", () => {
    // The seeded coffee has 1 bag, so a consume leaves 0 and its undo must restore 1.
    it("puts the scanned amount back and journals one compensating entry", async () => {
      expect((await consume("evt-undo-first")).status).toBe(201);
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 0 });

      const response = await undo("evt-undo-first");

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        idempotentReplay: false,
        item: { quantity: 1 },
      });
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1 });
      expect(await reversals()).toMatchObject([
        { item_id: "itm-coffee", delta: 1, source: "admin", reverts_event_id: "evt-undo-first" },
      ]);
    });

    it("applies a second undo of the same scan zero times, even when requests overlap", async () => {
      await consume("evt-undo-twice");

      const responses = await Promise.all([undo("evt-undo-twice"), undo("evt-undo-twice")]);

      expect(responses.map((response) => response.status).toSorted((a, b) => a - b)).toEqual([
        200, 201,
      ]);

      const again = await undo("evt-undo-twice");

      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ idempotentReplay: true, item: { quantity: 1 } });
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1 });
      expect(await reversals()).toHaveLength(1);
    });

    it("keeps an undone scan undone when the station replays it later", async () => {
      await consume("evt-undo-replayed");
      await undo("evt-undo-replayed");

      const replay = await consume("evt-undo-replayed");

      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ idempotentReplay: true, item: { quantity: 1 } });
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 1 });
      expect(
        await env.DB.prepare("SELECT COUNT(*) AS count FROM inventory_events").first(),
      ).toMatchObject({ count: 2 });
    });

    it("refuses a scan that a count already includes", async () => {
      await countedHoursAgo(2, 3);
      // Made three hours ago, before the count, so it never moved stock.
      await lateScan("evt-undo-absorbed", { mode: "consume", ageMs: 3 * hour });

      const response = await undo("evt-undo-absorbed");

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "scan_not_undoable" } });
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 3 });
      expect(await reversals()).toEqual([]);
    });

    it("refuses an undated consume that stock could not cover, since it was never subtracted", async () => {
      await env.DB.prepare(
        "UPDATE items SET quantity = 0, counted_at = NULL WHERE id = 'itm-coffee'",
      ).run();

      const scan = await lateScan("evt-undo-uncovered", {
        mode: "consume",
        ageMs: hour,
        ageIsMinimum: true,
      });

      expect(scan.status).toBe(201);
      expect(await latestActivity()).toMatchObject({ alreadyCounted: true, undoable: false });
      expect((await undo("evt-undo-uncovered")).status).toBe(409);
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 0 });
      expect(await reversals()).toEqual([]);
    });

    it("lets the database itself refuse a second undo row for one scan", async () => {
      await consume("evt-undo-unique");
      await undo("evt-undo-unique");

      await expect(
        env.DB.prepare(
          `INSERT INTO inventory_events (id, item_id, delta, source, reverts_event_id)
           VALUES ('evt-undo-duplicate', 'itm-coffee', 1, 'admin', 'evt-undo-unique')`,
        ).run(),
      ).rejects.toThrow(/UNIQUE/);
    });

    it("refuses a scan once a later count has covered it", async () => {
      await consume("evt-undo-then-counted");

      const recount = await postJson("/api/items/itm-coffee/link", dashboardSession, {
        onHand: 5,
        expectedQuantity: 0,
      });

      expect(recount.status).toBe(200);
      expect((await undo("evt-undo-then-counted")).status).toBe(409);
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 5 });
      expect(await reversals()).toEqual([]);
    });

    it("only undoes the newest scan, and never reaches back to an older one", async () => {
      await env.DB.prepare("UPDATE items SET quantity = 3 WHERE id = 'itm-coffee'").run();
      await consume("evt-undo-older");
      await consume("evt-undo-newer");

      expect((await undo("evt-undo-older")).status).toBe(409);
      expect((await undo("evt-undo-newer")).status).toBe(201);
      expect((await undo("evt-undo-older")).status).toBe(409);
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 2 });
    });

    it("refuses an undo that would take stock below zero, leaving everything as it was", async () => {
      await lateScan("evt-undo-restock", { mode: "restock" });

      const removed = await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
        eventId: "web-remove-both",
        delta: -2,
      });

      expect(removed.status).toBe(200);

      const response = await undo("evt-undo-restock");

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "negative_inventory" } });
      expect(await getItem(env.DB, "itm-coffee")).toMatchObject({ quantity: 0 });
      expect(await reversals()).toEqual([]);
    });

    it("offers undo only on the newest scan, and not after it was undone", async () => {
      await env.DB.prepare("UPDATE items SET quantity = 3 WHERE id = 'itm-coffee'").run();
      await consume("evt-undo-offer-a");
      await consume("evt-undo-offer-b");

      expect(await undoableEventIds()).toEqual(["evt-undo-offer-b"]);
      await undo("evt-undo-offer-b");
      expect(await undoableEventIds()).toEqual([]);
    });

    it("answers unknown and non-scan events, and requires a dashboard session", async () => {
      await postJson("/api/items/itm-coffee/adjust", dashboardSession, {
        eventId: "web-not-a-scan",
        delta: 1,
      });
      await consume("evt-undo-auth");

      expect((await undo("evt-undo-missing")).status).toBe(404);
      expect((await undo("web-not-a-scan")).status).toBe(409);
      expect((await undo("evt-undo-auth", deviceToken)).status).toBe(401);
      expect((await undo("evt-undo-auth", mcpWriteToken)).status).toBe(401);
      expect(await reversals()).toEqual([]);
    });
  });

  it("finds pantry items through MCP by name and status, one page at a time", async () => {
    await env.DB.prepare(
      `INSERT INTO items (id, name, unit, quantity, target_quantity, counted_at)
       VALUES ('itm-brown-rice', 'Brown rice', 'bag', 3, 1, ?), ('itm-rice', 'Jasmine rice', 'bag', 0, 1, ?)`,
    )
      .bind(daysAgo(1), daysAgo(20))
      .run();

    expect(itemIds(await querySnapshot({ search: "RICE jas" }, 60))).toEqual(["itm-rice"]);
    expect(itemIds(await querySnapshot({ status: "low" }, 61))).toEqual(["itm-coffee", "itm-rice"]);
    expect(itemIds(await querySnapshot({ search: "rice", status: "needs_check" }, 62))).toEqual([
      "itm-rice",
    ]);

    const first = await querySnapshot({ limit: 3 }, 63);
    expect(first).toMatchObject({
      matchedCount: 4,
      nextOffset: 3,
      summary: { itemCount: 4, lowStockCount: 2, unitsNeeded: 2, needsCheckCount: 3 },
    });
    expect(first).not.toHaveProperty("recentActivity");

    const rest = await querySnapshot({ limit: 3, offset: first.nextOffset }, 64);
    expect(rest).not.toHaveProperty("nextOffset");
    expect([...itemIds(first), ...itemIds(rest)]).toEqual([
      "itm-coffee",
      "itm-rice",
      "itm-brown-rice",
      "itm-oats",
    ]);
  });

  it("exports only low stock in dashboard order, including items without changes", async () => {
    await env.DB.prepare(
      "INSERT INTO items (id, name, unit, quantity, target_quantity) VALUES ('itm-apple', 'apples', 'bag', 0, 1)",
    ).run();

    const scan = await postJson("/api/device/scans", deviceToken, {
      eventId: "station-queue-export-01",
      tagUid: "A1B2C3D4",
      mode: "consume",
    });

    expect(scan.status).toBe(201);

    const exported = await exportQueue("json", 43);
    expect(exported.itemCount).toBe(2);
    expect(JSON.parse(exported.text)).toMatchObject([
      { itemId: "itm-apple", lastChange: null },
      {
        itemId: "itm-coffee",
        quantityNeeded: 2,
        lastChange: { delta: -1, source: "device" },
      },
    ]);
  });

  it("exports queue reasons through MCP in both formats", async () => {
    expect(await exportQueue("markdown", 40)).toEqual({
      itemCount: 1,
      text: "- [ ] Coffee beans — 1 bag (have 1 of 2; count needs a check)",
    });

    const countedAt = daysAgo(1);
    await env.DB.prepare("UPDATE items SET counted_at = ? WHERE id = 'itm-coffee'")
      .bind(countedAt)
      .run();

    expect((await exportQueue("markdown", 41)).text).toBe(
      `- [ ] Coffee beans — 1 bag (have 1 of 2; counted ${countedAt.slice(0, 10)})`,
    );
    expect(JSON.parse((await exportQueue("json", 42)).text)).toEqual([
      expect.objectContaining({
        itemId: "itm-coffee",
        quantityNeeded: 1,
        quantity: 1,
        targetQuantity: 2,
        countedAt,
        countStatus: "counted",
        lastChange: null,
      }),
    ]);
  });
});
