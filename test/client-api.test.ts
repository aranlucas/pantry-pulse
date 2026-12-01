import { describe, expect, it } from "vitest";

import { quantityCorrection } from "@/client/link-form";
import { snapshotSchema } from "@/client/snapshot";
import { pantrySnapshotSchema } from "@/shared/pantry";

const workerSnapshot = {
  generatedAt: "2026-09-17T00:00:00.000Z",
  summary: { itemCount: 1, lowStockCount: 1, unitsNeeded: 2 },
  items: [
    {
      id: "itm-milk",
      name: "Oat milk",
      unit: "carton",
      quantity: 1,
      targetQuantity: 3,
      rfidUid: "A1B2C3D4",
      catalogProvider: "example-grocery",
      providerItemId: "sku-1",
      countedAt: "2026-09-15T00:00:00.000Z",
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-17T00:00:00.000Z",
    },
  ],
  shoppingQueue: [
    {
      itemId: "itm-milk",
      name: "Oat milk",
      unit: "carton",
      quantityNeeded: 2,
      quantity: 1,
      targetQuantity: 3,
      catalogProvider: "example-grocery",
      providerItemId: "sku-1",
      countedAt: "2026-09-15T00:00:00.000Z",
      countStatus: "counted",
      lastChange: {
        delta: -1,
        source: "admin",
        reason: "manual adjustment",
        createdAt: "2026-09-17T00:00:00.000Z",
      },
    },
  ],
  recentActivity: [
    {
      eventId: "evt-consume",
      itemId: "itm-milk",
      itemName: "Oat milk",
      rfidUid: "A1B2C3D4",
      delta: -1,
      source: "admin",
      reason: "manual adjustment",
      deviceId: null,
      createdAt: "2026-09-17T00:00:00.000Z",
    },
    {
      eventId: "evt-restock",
      itemId: "itm-milk",
      itemName: "Oat milk",
      rfidUid: "A1B2C3D4",
      delta: 2,
      source: "device",
      reason: "RFID consume",
      deviceId: "pantry-station-1",
      createdAt: "2026-09-16T00:00:00.000Z",
    },
  ],
} as const;

describe("client snapshot contract", () => {
  it("maps Worker snapshot fields without aliases", () => {
    const snapshot = snapshotSchema.parse({
      ...workerSnapshot,
      station: { online: true, name: "ignored" },
      items: [
        {
          ...workerSnapshot.items[0],
          onHand: 99,
          tagUid: "DEADBEEF",
          target: 12,
          have: 8,
        },
      ],
      activity: [{ kind: "consumed", delta: 5 }],
      recentScans: [{ kind: "consumed" }],
    });

    expect(snapshot).toMatchObject({
      generatedAt: workerSnapshot.generatedAt,
      summary: workerSnapshot.summary,
      items: [
        {
          id: "itm-milk",
          quantity: 1,
          targetQuantity: 3,
          rfidUid: "A1B2C3D4",
          catalogProvider: "example-grocery",
        },
      ],
      shoppingQueue: [{ itemId: "itm-milk", quantityNeeded: 2 }],
      recentActivity: [
        { eventId: "evt-consume", delta: -1, reason: "manual adjustment" },
        { eventId: "evt-restock", delta: 2, reason: "RFID consume" },
      ],
    });
    expect(snapshot).not.toHaveProperty("station");
    expect(snapshot).not.toHaveProperty("activity");
    expect(snapshot.items[0]).not.toHaveProperty("onHand");
    expect(snapshot.items[0]).not.toHaveProperty("tagUid");
  });
});

describe("link form stock corrections", () => {
  it("leaves quantity out of metadata-only saves, including blank and unchanged zero", () => {
    expect(quantityCorrection("1", 1)).toEqual({ onHand: null });
    expect(quantityCorrection("01", 1)).toEqual({ onHand: null });
    expect(quantityCorrection("0", 0)).toEqual({ onHand: null });
    expect(quantityCorrection("  ", 1)).toEqual({ onHand: null });
  });

  it("includes the original count only for an explicit correction, including zero", () => {
    expect(quantityCorrection("4", 1)).toEqual({ onHand: 4, expectedQuantity: 1 });
    expect(quantityCorrection("0", 1)).toEqual({ onHand: 0, expectedQuantity: 1 });
    expect(quantityCorrection("1", 0)).toEqual({ onHand: 1, expectedQuantity: 0 });
  });

  it("still rejects invalid quantities before submitting a correction", () => {
    for (const value of ["-1", "1.5", "invalid"]) {
      expect(() => quantityCorrection(value, 1)).toThrow("On hand must be a whole number");
    }
  });
});

describe("tolerant snapshot boundary", () => {
  it.each([undefined, null, 0, false, {}, []])(
    "keeps positional fallback IDs for invalid identifiers: %j",
    (identifier) => {
      const snapshot = snapshotSchema.parse({
        items: [{ id: identifier }],
        shoppingQueue: [{ itemId: identifier }],
        recentActivity: [{ eventId: identifier }],
      });

      expect(snapshot.items[0]?.id).toBe("item-1");
      expect(snapshot.shoppingQueue[0]?.itemId).toBe("queue-1");
      expect(snapshot.recentActivity[0]?.eventId).toBe("event-1");
    },
  );

  it.each(["", "stable-id"])("preserves valid string identifiers: %j", (identifier) => {
    const snapshot = snapshotSchema.parse({
      items: [{ id: identifier }],
      shoppingQueue: [{ itemId: identifier }],
      recentActivity: [{ eventId: identifier }],
    });

    expect(snapshot.items[0]?.id).toBe(identifier);
    expect(snapshot.shoppingQueue[0]?.itemId).toBe(identifier);
    expect(snapshot.recentActivity[0]?.eventId).toBe(identifier);
  });

  it("preserves numeric strings, empty identifiers and fallback values", () => {
    const snapshot = snapshotSchema.parse({
      generatedAt: "known-time",
      summary: { itemCount: "0x10", lowStockCount: "  ", unitsNeeded: "Infinity" },
      items: [{ id: "", name: null, quantity: " 2.5 ", targetQuantity: false, rfidUid: "" }, null],
      shoppingQueue: [false],
      recentActivity: [{ eventId: "", source: "other", delta: "-2", createdAt: "known-time" }],
    });

    expect(snapshot.summary).toEqual({ itemCount: 16, lowStockCount: 0, unitsNeeded: 0 });
    expect(snapshot.items[0]).toMatchObject({
      id: "",
      name: "Unnamed item",
      quantity: 2.5,
      targetQuantity: 0,
      rfidUid: null,
    });
    expect(snapshot.items[1]).toMatchObject({ id: "item-2", quantity: 0 });
    expect(snapshot.shoppingQueue[0]).toMatchObject({ itemId: "queue-1" });
    expect(snapshot.recentActivity[0]).toMatchObject({ eventId: "", source: "admin", delta: -2 });
    expect(snapshotSchema.parse(null).items).toEqual([]);
    expect(snapshotSchema.parse([]).shoppingQueue).toEqual([]);
  });

  it("keeps queue reasons and never upgrades an unknown count status to confirmed", () => {
    const [line] = workerSnapshot.shoppingQueue;

    const snapshot = snapshotSchema.parse({
      ...workerSnapshot,
      shoppingQueue: [
        line,
        { ...line, itemId: "itm-unknown", countStatus: "verified", lastChange: { delta: "x" } },
        { itemId: "itm-legacy" },
      ],
    });

    expect(snapshot.items[0]?.countedAt).toBe("2026-09-15T00:00:00.000Z");
    expect(snapshot.shoppingQueue[0]).toEqual(line);
    expect(snapshot.shoppingQueue[1]).toMatchObject({
      countStatus: "needs_check",
      lastChange: null,
    });
    expect(snapshot.shoppingQueue[2]).toMatchObject({
      quantity: 0,
      countedAt: null,
      countStatus: "needs_check",
      lastChange: null,
    });
  });

  it("rejects unknown enum values in the strict snapshot contract and falls back in the dashboard", () => {
    const [line] = workerSnapshot.shoppingQueue;
    const [activity] = workerSnapshot.recentActivity;

    const payload = {
      ...workerSnapshot,
      shoppingQueue: [
        {
          ...line,
          countStatus: "unknown",
          lastChange: { ...line.lastChange, source: "other" },
        },
      ],
      recentActivity: [{ ...activity, source: "other" }],
    };

    const errors = pantrySnapshotSchema.safeParse(payload).error?.issues.map(({ path }) => path);

    expect(errors).toEqual(
      expect.arrayContaining([
        ["shoppingQueue", 0, "countStatus"],
        ["shoppingQueue", 0, "lastChange", "source"],
        ["recentActivity", 0, "source"],
      ]),
    );

    const snapshot = snapshotSchema.parse(payload);

    expect(snapshot.shoppingQueue[0]).toEqual({ ...line, countStatus: "needs_check" });
    expect(snapshot.recentActivity[0]).toEqual(activity);
  });
});
