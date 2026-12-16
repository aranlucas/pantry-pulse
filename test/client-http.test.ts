import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { restoreSession } from "@/client/session";
import { ApiError, confirmCount, createAdjuster, fetchSnapshot } from "@/client/api";
import { snapshotSchema } from "@/client/snapshot";
import { adjustInventorySchema } from "@/server/schemas";

describe("API error boundary", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ error: "station error" }, 400, "station error"],
    [{ error: { message: "nested error" } }, 422, "nested error"],
    [{ message: "top error", error: { message: "nested error" } }, 400, "top error"],
    [{ message: 0, error: { message: "nested error" } }, 400, "Request failed (400)."],
    [null, 401, "That token did not unlock this pantry."],
  ])("retains message precedence and fallbacks for %j", async (body, status, message) => {
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status })));
    await expect(fetchSnapshot("test-token")).rejects.toThrow(message);
  });
});

type CapturedRequest = { url: string; method: string | undefined; body: unknown };

describe("count confirmation request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends only a compare-and-set count, never link fields that could clear a tag", async () => {
    const requests: CapturedRequest[] = [];
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      requests.push({
        url,
        method: init?.method,
        body: z.json().parse(JSON.parse(z.string().parse(init?.body))),
      });

      return Promise.resolve(new Response(JSON.stringify({ item: {} }), { status: 200 }));
    });

    await confirmCount("test-token", "itm/milk", 3);

    expect(requests).toEqual([
      {
        url: "/api/items/itm%2Fmilk/link",
        method: "POST",
        body: { onHand: 3, expectedQuantity: 3 },
      },
    ]);
  });
});

// The Worker replays a reused event ID only when the event is identical
// (`assertMatchingEvent`), so requests are recorded as the Worker parses them.
type SentAdjustment = { url: string } & z.infer<typeof adjustInventorySchema>;

type Outcome = () => Promise<Response>;

const applied: Outcome = () => Promise.resolve(Response.json({ idempotentReplay: false }));
const offline: Outcome = () => Promise.reject(new TypeError("Failed to fetch"));
const timedOut: Outcome = () => Promise.reject(new DOMException("Aborted", "AbortError"));

const unavailable: Outcome = () =>
  Promise.resolve(Response.json({ error: { message: "D1 unavailable" } }, { status: 503 }));

const unreadable: Outcome = () => Promise.resolve(new Response("<html>proxy page</html>"));

function rejected(status: number): Outcome {
  return () => Promise.resolve(Response.json({ error: { message: "rejected" } }, { status }));
}

function stubAdjustments(...outcomes: Outcome[]): SentAdjustment[] {
  const sent: SentAdjustment[] = [];
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    sent.push({ url, ...adjustInventorySchema.parse(JSON.parse(z.string().parse(init?.body))) });

    return (outcomes.shift() ?? offline)();
  });

  return sent;
}

function snapshotWithActivity(eventId: string | undefined) {
  return snapshotSchema.parse({ recentActivity: [{ eventId }] });
}

describe("dashboard adjustment retries", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["a lost connection", offline],
    ["a timeout", timedOut],
    ["a station error", unavailable],
    ["an unreadable success response", unreadable],
  ])(
    "replays the same event after %s, then sends the next tap as a new change",
    async (_, failure) => {
      const sent = stubAdjustments(failure, applied, applied);
      const adjuster = createAdjuster("test-token");

      await expect(adjuster.adjust("itm-milk", 1)).rejects.toBeInstanceOf(ApiError);
      await adjuster.adjust("itm-milk", 1);
      await adjuster.adjust("itm-milk", 1);

      const [first, retry, next] = sent;
      expect(first).toMatchObject({ url: "/api/items/itm-milk/adjust", delta: 1 });
      expect(retry).toEqual(first);
      expect(next).toMatchObject({ url: first?.url, delta: 1 });
      expect(next?.eventId).not.toBe(first?.eventId);
    },
  );

  it.each([409, 422])("sends a new change after a definite HTTP %i rejection", async (status) => {
    const sent = stubAdjustments(rejected(status), applied);
    const adjuster = createAdjuster("test-token");

    await expect(adjuster.adjust("itm-milk", -1)).rejects.toMatchObject({ status });
    await adjuster.adjust("itm-milk", -1);

    expect(sent[1]?.eventId).not.toBe(sent[0]?.eventId);
  });

  it("keeps an unconfirmed event for its item and direction while other changes succeed", async () => {
    const sent = stubAdjustments(offline, applied, applied, applied);
    const adjuster = createAdjuster("test-token");

    await expect(adjuster.adjust("itm-milk", 1)).rejects.toMatchObject({ status: 0 });
    await adjuster.adjust("itm-milk", -1);
    await adjuster.adjust("itm-oats", 1);
    await adjuster.adjust("itm-milk", 1);

    const ids = sent.map((request) => request.eventId);
    expect(new Set(ids.slice(0, 3)).size).toBe(3);
    expect(ids[3]).toBe(ids[0]);
  });

  it("sends a new change once a snapshot shows the unconfirmed event was applied", async () => {
    const sent = stubAdjustments(timedOut, timedOut, applied);
    const adjuster = createAdjuster("test-token");

    await expect(adjuster.adjust("itm-milk", 1)).rejects.toMatchObject({ status: 408 });
    adjuster.settle(snapshotWithActivity("web-some-other-change"));
    await expect(adjuster.adjust("itm-milk", 1)).rejects.toMatchObject({ status: 408 });
    adjuster.settle(snapshotWithActivity(sent[0]?.eventId));
    await adjuster.adjust("itm-milk", 1);

    const ids = sent.map((request) => request.eventId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });
});

function stubBrowserSession(savedKey: string, savedValue: string) {
  const storage = new Map([[savedKey, savedValue]]);
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    isSecureContext: true,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  vi.stubGlobal("navigator", { cookieEnabled: true });

  return storage;
}

describe("dashboard session upgrade", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("exchanges the legacy token once and restores subsequent reloads using the tab identifier", async () => {
    const tabId = crypto.randomUUID();
    const storage = stubBrowserSession("pantry-pulse-admin-token", "previous-admin-token");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tabId, snapshot: {} }))
      .mockResolvedValueOnce(Response.json({}));

    vi.stubGlobal("fetch", fetchMock);

    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });
    expect(storage.has("pantry-pulse-admin-token")).toBe(false);
    expect([...storage.values()]).toEqual([tabId]);
    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });

    const [loginUrl, login] = fetchMock.mock.calls[0] ?? [];
    const [reloadUrl, reload] = fetchMock.mock.calls[1] ?? [];
    expect(loginUrl).toBe("/api/session");
    expect(new Headers(login?.headers).get("Authorization")).toBe("Bearer previous-admin-token");
    expect(reloadUrl).toBe("/api/snapshot");
    const headers = new Headers(reload?.headers);
    expect(headers.get("X-Pantry-Tab")).toBe(tabId);
    expect(headers.has("Authorization")).toBe(false);
  });

  it("retries a legacy exchange after a station outage on the next reload", async () => {
    const tabId = crypto.randomUUID();
    const storage = stubBrowserSession("pantry-pulse-admin-token", "previous-admin-token");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ tabId, snapshot: {} }));

    vi.stubGlobal("fetch", fetchMock);

    expect(await restoreSession()).toMatchObject({ phase: "locked" });
    expect(storage.get("pantry-pulse-admin-token")).toBe("previous-admin-token");
    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });
    expect(storage.has("pantry-pulse-admin-token")).toBe(false);
  });

  it("restores the same tab on reload after a network failure", async () => {
    const tabId = crypto.randomUUID();
    const storage = stubBrowserSession("pantry-pulse-tab", tabId);

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json({}));

    vi.stubGlobal("fetch", fetchMock);

    expect(await restoreSession()).toMatchObject({ phase: "locked" });
    expect(storage.get("pantry-pulse-tab")).toBe(tabId);
    expect(await restoreSession()).toMatchObject({ phase: "ready", tabId });
  });

  it.each([
    ["pantry-pulse-tab", 401],
    ["pantry-pulse-admin-token", 403],
  ] as const)("forgets rejected %s credentials on HTTP %i", async (key, status) => {
    const storage = stubBrowserSession(key, crypto.randomUUID());
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({}, { status }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await restoreSession()).toMatchObject({ phase: "locked" });
    expect(storage.has(key)).toBe(false);
    expect(await restoreSession()).toEqual({ phase: "locked" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
