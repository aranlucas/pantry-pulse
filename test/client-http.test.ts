import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { restoreSession } from "@/client/session";
import { ApiError, createAdjuster, createItem, fetchSnapshot, recordCount } from "@/client/api";
import { saveCheckedCount } from "@/client/check-save";
import { savedItemSchema, snapshotSchema } from "@/client/snapshot";
import { adjustInventorySchema } from "@/server/schemas";

beforeEach(() => {
  vi.stubGlobal("window", { setTimeout, clearTimeout });
});

afterEach(() => vi.unstubAllGlobals());

describe("API error boundary", () => {
  it.each([
    [{ error: "station error" }, 400, "station error"],
    [{ error: { message: "nested error" } }, 422, "nested error"],
    [{ message: "top error", error: { message: "nested error" } }, 400, "top error"],
    [{ message: 0, error: { message: "nested error" } }, 400, "Request failed (400)."],
    [null, 401, "Sign in to access this pantry."],
  ])("retains message precedence and fallbacks for %j", async (body, status, message) => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status })));
    await expect(fetchSnapshot()).rejects.toThrow(message);
  });
});

type CapturedRequest = { url: string; method: string | undefined; body: unknown };

describe("count confirmation request", () => {
  it("sends only a compare-and-set count, never link fields that could clear a tag", async () => {
    const requests: CapturedRequest[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      requests.push({
        url,
        method: init?.method,
        body: z.json().parse(JSON.parse(z.string().parse(init?.body))),
      });

      return Promise.resolve(Response.json({ item: { id: "itm/milk", quantity: 3 } }));
    });

    await recordCount("itm/milk", 3);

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
  it("shares one write for overlapping taps, then accepts a new tap after success", async () => {
    const sent = stubAdjustments(applied, applied);
    const adjuster = createAdjuster();

    await Promise.all([adjuster.adjust("itm-milk", -1), adjuster.adjust("itm-milk", -1)]);
    expect(sent).toHaveLength(1);

    await adjuster.adjust("itm-milk", -1);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.eventId).not.toBe(sent[0]?.eventId);
  });

  it("shares a lost response and reuses that event on retry without blocking other changes", async () => {
    const sent = stubAdjustments(offline, applied, applied, applied);
    const adjuster = createAdjuster();

    await Promise.all([
      expect(adjuster.adjust("itm-milk", 1)).rejects.toMatchObject({ status: 0 }),
      expect(adjuster.adjust("itm-milk", 1)).rejects.toMatchObject({ status: 0 }),
      adjuster.adjust("itm-milk", -1),
      adjuster.adjust("itm-oats", 1),
    ]);
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map(({ eventId }) => eventId)).size).toBe(3);

    await adjuster.adjust("itm-milk", 1);
    expect(sent[3]).toEqual(sent[0]);
  });

  it("keeps a snapshot confirmation when the write times out afterwards", async () => {
    const sent = stubAdjustments(timedOut, applied);
    const adjuster = createAdjuster();

    const pending = adjuster.adjust("itm-milk", 1);
    adjuster.settle(snapshotWithActivity(sent[0]?.eventId));
    await expect(pending).resolves.toBeUndefined();

    await adjuster.adjust("itm-milk", 1);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.eventId).not.toBe(sent[0]?.eventId);
  });

  it.each([
    ["a lost connection", offline],
    ["a timeout", timedOut],
    ["a station error", unavailable],
    ["an unreadable success response", unreadable],
  ])(
    "replays the same event after %s, then sends the next tap as a new change",
    async (_, failure) => {
      const sent = stubAdjustments(failure, applied, applied);
      const adjuster = createAdjuster();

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
    const adjuster = createAdjuster();

    await expect(adjuster.adjust("itm-milk", -1)).rejects.toMatchObject({ status });
    await adjuster.adjust("itm-milk", -1);

    expect(sent[1]?.eventId).not.toBe(sent[0]?.eventId);
  });

  it("keeps an unconfirmed event for its item and direction while other changes succeed", async () => {
    const sent = stubAdjustments(offline, applied, applied, applied);
    const adjuster = createAdjuster();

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
    const adjuster = createAdjuster();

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

/** The write gets `outcome`; afterwards the pantry holds `items`. */
function stubWrite(outcome: Outcome, items: unknown[]): void {
  vi.stubGlobal("fetch", (url: string) =>
    url === "/api/snapshot" ? Promise.resolve(Response.json({ items })) : outcome(),
  );
}

describe("adding an item", () => {
  const flour = { id: "itm-new", name: "Flour", unit: "bag", quantity: 1, targetQuantity: 2 };
  const sugar = { ...flour, name: "Sugar" };

  // A repeated ID is rejected as existing, or as over the limit once the pantry is full.
  it.each([
    ["lost its response", offline],
    ["was repeated", rejected(409)],
  ])("succeeds when the pantry holds the item although the request %s", async (_, outcome) => {
    stubWrite(outcome, [flour]);
    await expect(createItem(flour)).resolves.toBeUndefined();
  });

  it("never reports an edited form as added when an earlier version was", async () => {
    stubWrite(rejected(409), [flour]);
    await expect(createItem(sugar)).rejects.toThrow("already added Flour");
  });

  it("reports a failure when the pantry does not hold the item", async () => {
    stubWrite(rejected(409), []);
    await expect(createItem(flour)).rejects.toMatchObject({ status: 409 });
  });
});

function stored(quantity: number, countedAt: string, countDoubtedAt: string | null = null) {
  return savedItemSchema.parse({ item: { id: "itm-milk", quantity, countedAt, countDoubtedAt } })
    .item;
}

describe("saving a count from the pantry check", () => {
  const shown = stored(2, "2026-12-22T10:00:00.000Z");
  const recounted = "2026-12-22T10:05:00.000Z";

  it("recognises its own count after a lost response", async () => {
    const latest = stored(3, recounted);
    stubWrite(timedOut, [latest]);
    await expect(saveCheckedCount(shown, 3)).resolves.toEqual({ saved: true, item: latest });
  });

  it.each([
    ["someone else's count after a rejection", rejected(409), stored(3, recounted)],
    ["a scan that reached the same number", timedOut, stored(3, "2026-12-22T10:00:00.000Z")],
    ["a count a late scan put in doubt", timedOut, stored(3, recounted, recounted)],
  ])("does not claim %s as its own", async (_, outcome, latest) => {
    stubWrite(outcome, [latest]);
    await expect(saveCheckedCount(shown, 3)).resolves.toMatchObject({ saved: false, item: latest });
  });
});

describe("dashboard session restore", () => {
  it("sends no credentials and retries after an outage", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json({}));

    vi.stubGlobal("fetch", request);
    expect(await restoreSession()).toMatchObject({ phase: "locked" });
    expect(await restoreSession()).toMatchObject({ phase: "ready" });

    for (const [path, init] of request.mock.calls) {
      expect(path).toBe("/api/snapshot");
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    }
  });
});
