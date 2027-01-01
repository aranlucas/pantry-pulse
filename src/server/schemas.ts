import { z } from "zod";

export const itemIdSchema = z
  .string()
  .trim()
  .min(3)
  .max(80)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, "Invalid item ID");

export const eventIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, "Invalid event ID");

export const rfidUidSchema = z
  .string()
  // Separators are fine. Dropping a mistyped letter would link a tag that never scans.
  .regex(/^[^g-z]*$/i, "RFID UID can contain only 0-9, A-F and separators")
  .transform((value) => value.replaceAll(/[^0-9a-f]/gi, "").toUpperCase())
  .pipe(
    z
      .string()
      .min(8, "RFID UID must contain at least four bytes")
      .max(32, "RFID UID is too long")
      .refine((value) => value.length % 2 === 0, "RFID UID must contain full bytes"),
  );

export const createItemSchema = z.object({
  id: itemIdSchema.optional(),
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().min(1).max(32).default("item"),
  quantity: z.number().int().min(0).max(100_000).default(0),
  targetQuantity: z.number().int().min(0).max(100_000).default(1),
});

export const adjustInventorySchema = z.object({
  eventId: eventIdSchema,
  delta: z
    .number()
    .int()
    .min(-1000)
    .max(1000)
    .refine((value) => value !== 0),
  reason: z.string().trim().min(1).max(80).default("manual adjustment"),
});

export const deviceScanSchema = z.object({
  eventId: eventIdSchema,
  tagUid: rfidUidSchema,
  mode: z.enum(["restock", "consume"]),
  amount: z.number().int().min(1).max(100).default(1),
  // Clock-free time: how long before this request the scan happened. The station
  // drops scans rejected with 4xx, so an implausible age is clamped, not refused.
  ageMs: z.number().min(0).optional(),
  ageIsMinimum: z.boolean().default(false),
});

const linkFieldsSchema = z.object({
  // Not a union, which would replace the reason for a refusal with "Invalid input".
  rfidUid: rfidUidSchema.nullable().optional(),
  catalogProvider: z.union([z.string().trim().min(1).max(40), z.null()]).optional(),
  providerItemId: z.union([z.string().trim().min(1).max(160), z.null()]).optional(),
});

const emptyPatch = "At least one link field is required";

// A lone `expectedQuantity` only guards a write; it is not a change.
export const dashboardLinkItemSchema = linkFieldsSchema
  .extend({
    name: z.string().trim().min(1).max(120).optional(),
    unit: z.union([z.string().trim().min(1).max(32), z.null()]).optional(),
    expectedQuantity: z.number().int().min(0).max(100_000).optional(),
    onHand: z.union([z.number().int().min(0).max(100_000), z.null()]).optional(),
    target: z.union([z.number().int().min(0).max(100_000), z.null()]).optional(),
  })
  .refine(({ expectedQuantity: _guard, ...change }) => Object.keys(change).length > 0, emptyPatch);

export const mcpAdjustSchema = adjustInventorySchema.extend({
  itemId: itemIdSchema,
});

export const mcpLinkSchema = linkFieldsSchema
  .extend({ itemId: itemIdSchema })
  .refine(({ itemId: _item, ...change }) => Object.keys(change).length > 0, emptyPatch);

export const shoppingExportSchema = z.object({
  format: z.enum(["markdown", "json"]).default("markdown"),
});

export const snapshotQuerySchema = z.object({
  search: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Only items whose name contains every one of these words"),
  status: z
    .enum(["all", "low", "needs_check"])
    .default("all")
    .describe("low: below target. needs_check: count not confirmed recently"),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).default(0).describe("Pass nextOffset to read the next page"),
  activity: z.number().int().min(0).max(30).default(0).describe("How many recent changes to add"),
});
