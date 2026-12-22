import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { itemSchema, type ShoppingNeed } from "../shared/pantry";
import { countStatusSchema, inventorySourceSchema } from "../shared/pantry-enums";
import { applyAdjustment, getInventory, getSnapshot, linkItem } from "./repository";
import {
  mcpAdjustSchema,
  mcpLinkSchema,
  shoppingExportSchema,
  snapshotQuerySchema,
} from "./schemas";
import type { McpAccess, PantryItem } from "./types";
import { countStatus, PantryError } from "./types";

const adjustmentResultSchema = z.object({
  item: itemSchema,
  eventId: z.string(),
  idempotentReplay: z.boolean(),
});

/** What an assistant needs per item. Absent optional fields mean "none", to save tokens. */
const snapshotViewSchema = z.object({
  generatedAt: z.string(),
  summary: z.object({
    itemCount: z.number(),
    lowStockCount: z.number(),
    unitsNeeded: z.number(),
    needsCheckCount: z.number(),
  }),
  matchedCount: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      unit: z.string(),
      quantity: z.number(),
      targetQuantity: z.number(),
      countStatus: countStatusSchema,
      rfidUid: z.string().optional(),
      catalogProvider: z.string().optional(),
      providerItemId: z.string().optional(),
    }),
  ),
  nextOffset: z.number().optional(),
  recentActivity: z
    .array(
      z.object({
        itemId: z.string(),
        itemName: z.string(),
        delta: z.number(),
        source: inventorySourceSchema,
        reason: z.string(),
        at: z.string(),
        alreadyCounted: z.boolean().optional(),
      }),
    )
    .optional(),
});

function snapshotView(
  snapshot: Awaited<ReturnType<typeof getInventory>>,
  { search, status, limit, offset, activity }: z.infer<typeof snapshotQuerySchema>,
): z.infer<typeof snapshotViewSchema> {
  const now = new Date(snapshot.generatedAt);
  const words = search?.toLowerCase().split(/\s+/) ?? [];
  const needsCheck = (item: PantryItem) => countStatus(item, now) === "needs_check";

  const matched = snapshot.items.filter((item) => {
    const name = item.name.toLowerCase();

    return (
      words.every((word) => name.includes(word)) &&
      (status !== "low" || item.quantity < item.targetQuantity) &&
      (status !== "needs_check" || needsCheck(item))
    );
  });

  const end = offset + limit;

  return {
    generatedAt: snapshot.generatedAt,
    summary: { ...snapshot.summary, needsCheckCount: snapshot.items.filter(needsCheck).length },
    matchedCount: matched.length,
    items: matched.slice(offset, end).map((item) => ({
      id: item.id,
      name: item.name,
      unit: item.unit,
      quantity: item.quantity,
      targetQuantity: item.targetQuantity,
      countStatus: countStatus(item, now),
      ...(item.rfidUid && { rfidUid: item.rfidUid }),
      ...(item.catalogProvider && { catalogProvider: item.catalogProvider }),
      ...(item.providerItemId && { providerItemId: item.providerItemId }),
    })),
    ...(end < matched.length && { nextOffset: end }),
    ...(activity > 0 && {
      recentActivity: snapshot.recentActivity.map((change) => ({
        itemId: change.itemId,
        itemName: change.itemName,
        delta: change.delta,
        source: change.source,
        reason: change.reason,
        at: change.occurredAt ?? change.createdAt,
        ...(change.alreadyCounted && { alreadyCounted: true }),
      })),
    }),
  };
}

function result<T extends Record<string, unknown>>(value: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value,
  };
}

/** One checklist line that also says why the item is queued and how sure the count is. */
function markdownQueueLine(item: ShoppingNeed): string {
  const count =
    item.countStatus === "counted" && item.countedAt
      ? `counted ${item.countedAt.slice(0, 10)}`
      : "count needs a check";

  return `- [ ] ${item.name} — ${item.quantityNeeded} ${item.unit} (have ${item.quantity} of ${item.targetQuantity}; ${count})`;
}

function toolError(cause: unknown) {
  if (!(cause instanceof PantryError)) {
    // oxlint-disable-next-line no-console
    console.error("Unexpected Pantry Pulse MCP tool error", cause);
  }

  const message = cause instanceof PantryError ? cause.message : "Pantry operation failed";

  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createPantryMcpServer(env: Cloudflare.Env, access: McpAccess): McpServer {
  const server = new McpServer({ name: "pantry-pulse", version: "0.1.0" });

  server.registerTool(
    "pantry_snapshot",
    {
      title: "Pantry snapshot",
      description:
        "Read pantry items and totals. Use search to look up an item and status to list only low stock or counts that need a check. summary covers the whole pantry; items is one page of matchedCount matches, with nextOffset when more remain. For the reasons behind a shopping list, use shopping_queue_export.",
      inputSchema: snapshotQuerySchema,
      outputSchema: snapshotViewSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (query) => {
      try {
        return result(snapshotView(await getInventory(env.DB, query.activity), query));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "shopping_queue_export",
    {
      title: "Export shopping queue",
      description:
        "Export only the quantities needed to bring low-stock pantry items back to their targets. Each line includes the current count, target, last change, and whether the count was confirmed recently or needs a check.",
      inputSchema: shoppingExportSchema,
      outputSchema: z.object({
        format: z.enum(["markdown", "json"]),
        itemCount: z.number(),
        text: z.string(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ format }) => {
      try {
        const snapshot = await getSnapshot(env.DB);

        const text =
          format === "json"
            ? JSON.stringify(snapshot.shoppingQueue)
            : snapshot.shoppingQueue.length === 0
              ? "Pantry is stocked."
              : snapshot.shoppingQueue.map(markdownQueueLine).join("\n");

        return result({ format, itemCount: snapshot.shoppingQueue.length, text });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  if (access === "write") {
    server.registerTool(
      "pantry_adjust",
      {
        title: "Adjust pantry inventory",
        description:
          "Apply an inventory delta. Supply a stable eventId when retrying; duplicate identical events are safe and apply once.",
        inputSchema: mcpAdjustSchema,
        outputSchema: adjustmentResultSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          return result({ ...(await applyAdjustment(env.DB, { ...input, source: "mcp" })) });
        } catch (error) {
          return toolError(error);
        }
      },
    );

    server.registerTool(
      "pantry_link_item",
      {
        title: "Link pantry item",
        description:
          "Link or clear an item's RFID tag and optional provider-agnostic catalog reference.",
        inputSchema: mcpLinkSchema,
        outputSchema: z.object({ item: itemSchema }),
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      async ({ itemId, ...patch }) => {
        try {
          return result({ item: await linkItem(env.DB, itemId, patch) });
        } catch (error) {
          return toolError(error);
        }
      },
    );
  }

  return server;
}

export function createPantryMcpHandler(env: Cloudflare.Env, access: McpAccess) {
  return createMcpHandler(() => createPantryMcpServer(env, access), {
    route: "/mcp",
    corsOptions: false,
    legacy: "stateless",
    responseMode: "auto",
  });
}
