import { z } from "zod";
import { countStatusSchema, inventorySourceSchema } from "./pantry-enums";

/**
 * A stated on-hand count older than this needs a fresh check. Two weeks keeps
 * one weekly restock review of slack and matches the roadmap's pilot window.
 */
export const countCheckAfterDays = 14;

export const itemSchema = z.object({
  id: z.string(),
  name: z.string(),
  unit: z.string(),
  quantity: z.number(),
  targetQuantity: z.number(),
  rfidUid: z.string().nullable(),
  catalogProvider: z.string().nullable(),
  providerItemId: z.string().nullable(),
  /** Last time someone stated the absolute on-hand count; relative scans never set it. */
  countedAt: z.string().nullable(),
  /** Set when a late scan of unknown age may already be part of that count. */
  countDoubtedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const pantrySnapshotSchema = z.object({
  generatedAt: z.string(),
  summary: z.object({
    itemCount: z.number(),
    lowStockCount: z.number(),
    unitsNeeded: z.number(),
  }),
  items: z.array(itemSchema),
  shoppingQueue: z.array(
    z.object({
      itemId: z.string(),
      name: z.string(),
      unit: z.string(),
      quantityNeeded: z.number(),
      /** Why the item is queued: it has `quantity` of its `targetQuantity`. */
      quantity: z.number(),
      targetQuantity: z.number(),
      catalogProvider: z.string().nullable(),
      providerItemId: z.string().nullable(),
      countedAt: z.string().nullable(),
      countDoubtedAt: z.string().nullable(),
      countStatus: countStatusSchema,
      /** Most recent applied journal entry, or null once history aged out of retention. */
      lastChange: z
        .object({
          delta: z.number(),
          source: inventorySourceSchema,
          reason: z.string(),
          createdAt: z.string(),
        })
        .nullable(),
    }),
  ),
  recentActivity: z.array(
    z.object({
      eventId: z.string(),
      itemId: z.string(),
      itemName: z.string(),
      rfidUid: z.string().nullable(),
      delta: z.number(),
      source: inventorySourceSchema,
      reason: z.string(),
      deviceId: z.string().nullable(),
      /** When the change reached the Worker. */
      createdAt: z.string(),
      /** When a station scan happened, if the station knew. */
      occurredAt: z.string().nullable(),
      /** A later count already included this change, so it did not move stock. */
      alreadyCounted: z.boolean(),
    }),
  ),
});

export type PantryItem = z.infer<typeof itemSchema>;

export type PantrySnapshot = z.infer<typeof pantrySnapshotSchema>;

export type ShoppingNeed = PantrySnapshot["shoppingQueue"][number];

export type ShoppingNeedChange = NonNullable<ShoppingNeed["lastChange"]>;

export type CountStatus = ShoppingNeed["countStatus"];

export type InventoryActivity = PantrySnapshot["recentActivity"][number];

export type InventorySource = InventoryActivity["source"];

/** A count is confirmed only when someone stated it within the check window and nothing cast doubt on it. */
export function countStatus(
  { countedAt, countDoubtedAt }: Pick<PantryItem, "countedAt" | "countDoubtedAt">,
  now: Date,
): CountStatus {
  const counted = countedAt === null ? Number.NaN : Date.parse(countedAt);

  if (Number.isNaN(counted) || countDoubtedAt !== null) {
    return "needs_check";
  }

  const ageMs = now.getTime() - counted;

  return ageMs <= countCheckAfterDays * 24 * 60 * 60 * 1000 ? "counted" : "needs_check";
}
