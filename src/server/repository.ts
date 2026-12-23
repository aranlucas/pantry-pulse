import type {
  InventoryActivity,
  InventorySource,
  PantryItem,
  PantrySnapshot,
  ShoppingNeed,
  ShoppingNeedChange,
} from "./types";
import { countStatus, PantryError } from "./types";

const itemColumns = `
  id,
  name,
  unit,
  quantity,
  target_quantity AS targetQuantity,
  rfid_uid AS rfidUid,
  catalog_provider AS catalogProvider,
  provider_item_id AS providerItemId,
  counted_at AS countedAt,
  count_doubted_at AS countDoubtedAt,
  created_at AS createdAt,
  updated_at AS updatedAt
`;

const maxItems = 500;

interface EventRow {
  id: string;
  itemId: string;
  delta: number;
  source: InventorySource;
  reason: string;
  deviceId: string | null;
}

/** How long ago a scan happened. `isMinimum`: the station only knows it was at least this long. */
export interface ScanAge {
  ms: number;
  isMinimum: boolean;
}

export interface AdjustmentInput {
  eventId: string;
  itemId: string;
  delta: number;
  source: InventorySource;
  reason: string;
  deviceId?: string | null;
  age?: ScanAge;
}

type ScanInput = Omit<AdjustmentInput, "itemId"> & { rfidUid: string };

export interface AdjustmentResult {
  item: PantryItem;
  eventId: string;
  idempotentReplay: boolean;
}

type CreateItemInput = {
  id?: string;
  name: string;
  unit: string;
  quantity: number;
  targetQuantity: number;
};

type ItemLinkPatch = {
  rfidUid?: string | null;
  catalogProvider?: string | null;
  providerItemId?: string | null;
  name?: string;
  unit?: string | null;
  quantity?: number | null;
  expectedQuantity?: number;
  targetQuantity?: number | null;
};

type RetentionReport = { removed: number; tombstoneCount: number };

type CountRow = { count: number };

type ActivityRow = Omit<InventoryActivity, "alreadyCounted" | "undoable"> & {
  alreadyCounted: number;
  undoable: number;
};

type LatestChangeRow = ShoppingNeedChange & { itemId: string };

function changes(result: D1Result): number {
  return result.meta.changes ?? 0;
}

function batchResult<T>(results: D1Result<T>[], index: number): D1Result<T> {
  const result = results.at(index);

  if (result === undefined) {
    throw new Error(`D1 batch returned no result at index ${index}`);
  }

  return result;
}

/** Finds an event in the journal or, once its details aged out, among the tombstones. */
function eventStatement(db: D1Database, eventId: string): D1PreparedStatement {
  const columns = "id, item_id AS itemId, delta, source, reason, device_id AS deviceId";

  return db
    .prepare(
      `SELECT ${columns} FROM inventory_events WHERE id = ?1
       UNION ALL
       SELECT ${columns} FROM event_tombstones WHERE id = ?1
       LIMIT 1`,
    )
    .bind(eventId);
}

function itemStatement(
  db: D1Database,
  column: "id" | "rfid_uid",
  value: string,
): D1PreparedStatement {
  return db.prepare(`SELECT ${itemColumns} FROM items WHERE ${column} = ?`).bind(value);
}

type Lookup = { item: PantryItem | undefined; event: EventRow | undefined };

function lookupFrom(results: D1Result[], itemIndex: number, eventIndex: number): Lookup {
  // SAFETY: Callers pass the positions of itemStatement and eventStatement, whose
  // projections are exactly PantryItem and EventRow.
  return {
    item: batchResult(results, itemIndex).results[0] as PantryItem | undefined,
    event: batchResult(results, eventIndex).results[0] as EventRow | undefined,
  };
}

function assertMatchingEvent(existing: EventRow, input: AdjustmentInput): void {
  if (
    existing.itemId !== input.itemId ||
    existing.delta !== input.delta ||
    existing.source !== input.source ||
    existing.reason !== input.reason ||
    existing.deviceId !== (input.deviceId ?? null)
  ) {
    throw new PantryError(
      "That event ID was already used for a different inventory change",
      409,
      "event_id_conflict",
    );
  }
}

export function getItem(db: D1Database, itemId: string): Promise<PantryItem | null> {
  return itemStatement(db, "id", itemId).first<PantryItem>();
}

export async function createItem(db: D1Database, input: CreateItemInput): Promise<PantryItem> {
  const id = input.id ?? `itm-${crypto.randomUUID()}`;

  try {
    const insert = await db
      .prepare(
        `INSERT INTO items (id, name, unit, quantity, target_quantity, counted_at)
         SELECT ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE (SELECT COUNT(*) FROM items) < ?`,
      )
      .bind(id, input.name, input.unit, input.quantity, input.targetQuantity, maxItems)
      .run();

    if (changes(insert) === 0) {
      throw new PantryError(`A pantry can contain at most ${maxItems} items`, 409, "item_limit");
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      throw new PantryError("An item with that ID already exists", 409, "item_exists");
    }

    throw error;
  }

  const created = await getItem(db, id);

  if (!created) {
    throw new Error("Created item could not be reloaded");
  }

  return created;
}

async function commitAdjustment(db: D1Database, input: AdjustmentInput): Promise<AdjustmentResult> {
  const { age } = input;
  // The latest moment the change can have happened. Without an age it happened just now.
  const latest = age ? new Date(Math.max(0, Date.now() - age.ms)).toISOString() : null;
  const undated = age?.isMinimum ? 1 : 0;

  let results: D1Result[];

  try {
    results = await db.batch([
      // A count made after the scan already includes it, so that scan must not move
      // stock again. An undated consume that stock cannot cover was counted too; stock
      // nobody has counted dates from when the item was added, as in migration 0003.
      db
        .prepare(
          `INSERT OR IGNORE INTO inventory_events
            (id, item_id, delta, source, reason, device_id, occurred_at, absorbed_by_count_at)
           SELECT ?1, id, ?2, ?3, ?4, ?5, ?6,
                  CASE
                    WHEN counted_at > ?7 THEN counted_at
                    WHEN ?8 = 1 AND quantity + ?2 < 0 THEN COALESCE(counted_at, created_at)
                  END
           FROM items
           WHERE id = ?9 AND NOT EXISTS (SELECT 1 FROM event_tombstones WHERE id = ?1)`,
        )
        .bind(
          input.eventId,
          input.delta,
          input.source,
          input.reason,
          input.deviceId ?? null,
          undated ? null : latest,
          latest,
          undated,
          input.itemId,
        ),
      // An undated scan may or may not predate the last count: ask for a fresh one.
      db
        .prepare(
          `UPDATE items
           SET quantity = quantity + (
                 SELECT CASE WHEN absorbed_by_count_at IS NULL THEN delta ELSE 0 END
                 FROM inventory_events WHERE id = ?1
               ),
               count_doubted_at = CASE
                 WHEN ?2 = 1 AND counted_at <= ?3 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 ELSE count_doubted_at
               END,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?4
             AND EXISTS (
               SELECT 1 FROM inventory_events WHERE id = ?1 AND applied_at IS NULL
             )`,
        )
        .bind(input.eventId, undated, latest, input.itemId),
      db
        .prepare(
          `UPDATE inventory_events
           SET applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ? AND applied_at IS NULL`,
        )
        .bind(input.eventId),
      itemStatement(db, "id", input.itemId),
      eventStatement(db, input.eventId),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("CHECK constraint failed")) {
      throw new PantryError("Inventory cannot be adjusted below zero", 409, "negative_inventory");
    }

    throw error;
  }

  const { item, event } = lookupFrom(results, 3, 4);

  if (!item || !event) {
    throw new Error("Adjusted item could not be reloaded");
  }

  assertMatchingEvent(event, input);

  return {
    item,
    eventId: input.eventId,
    idempotentReplay: changes(batchResult(results, 0)) === 0,
  };
}

function replayed(event: EventRow, item: PantryItem, input: AdjustmentInput): AdjustmentResult {
  assertMatchingEvent(event, input);

  return { item, eventId: input.eventId, idempotentReplay: true };
}

export async function applyAdjustment(
  db: D1Database,
  input: AdjustmentInput,
): Promise<AdjustmentResult> {
  const { item, event } = lookupFrom(
    await db.batch([itemStatement(db, "id", input.itemId), eventStatement(db, input.eventId)]),
    0,
    1,
  );

  if (!item) {
    throw new PantryError("Inventory item not found", 404, "item_not_found");
  }

  return event ? replayed(event, item, input) : commitAdjustment(db, input);
}

/** Apply a station scan to the item its tag is linked to. `admit` runs only for new scans. */
export async function applyScan(
  db: D1Database,
  { rfidUid, ...scan }: ScanInput,
  admit: () => Promise<void>,
): Promise<AdjustmentResult> {
  const { item, event } = lookupFrom(
    await db.batch([itemStatement(db, "rfid_uid", rfidUid), eventStatement(db, scan.eventId)]),
    0,
    1,
  );

  if (!item) {
    throw new PantryError("This RFID tag is not linked to a pantry item", 404, "tag_not_linked");
  }

  const input = { ...scan, itemId: item.id };

  if (event) {
    return replayed(event, item, input);
  }

  await admit();

  return commitAdjustment(db, input);
}

type IdRow = { id: string };

type ScanRow = {
  id: string;
  itemId: string;
  source: InventorySource;
  revertsEventId: string | null;
};

/**
 * Undo the newest station scan, once. Repeating the request returns the original undo.
 * A scan a count already covers, or one that is no longer the newest, is refused.
 */
export async function undoScan(db: D1Database, scanId: string): Promise<AdjustmentResult> {
  const lookup = await db.batch([
    db
      .prepare(
        `SELECT id, item_id AS itemId, source, reverts_event_id AS revertsEventId
         FROM inventory_events WHERE id = ?`,
      )
      .bind(scanId),
    db.prepare("SELECT id FROM inventory_events WHERE reverts_event_id = ?").bind(scanId),
  ]);

  // SAFETY: The first statement projects exactly ScanRow.
  const scan = batchResult(lookup, 0).results[0] as ScanRow | undefined;
  // SAFETY: The second statement projects exactly IdRow.
  const earlier = batchResult(lookup, 1).results[0] as IdRow | undefined;

  if (!scan) {
    throw new PantryError("That scan is no longer in the journal", 404, "scan_not_found");
  }

  if (scan.source !== "device" || scan.revertsEventId !== null) {
    throw new PantryError("Only a station scan can be undone", 409, "scan_not_undoable");
  }

  const reversalId = earlier?.id ?? `evt-${crypto.randomUUID()}`;
  let results: D1Result[];

  try {
    results = await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO inventory_events
            (id, item_id, delta, source, reason, reverts_event_id)
           SELECT ?1, item_id, -delta, 'admin', 'Undo station scan', id
           FROM inventory_events
           WHERE id = ?2 AND ${undoableScan("inventory_events")}`,
        )
        .bind(reversalId, scanId),
      db
        .prepare(
          `UPDATE items
           SET quantity = quantity + (
                 SELECT delta FROM inventory_events WHERE id = ?1 AND applied_at IS NULL
               ),
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?2
             AND EXISTS (SELECT 1 FROM inventory_events WHERE id = ?1 AND applied_at IS NULL)`,
        )
        .bind(reversalId, scan.itemId),
      db
        .prepare(
          `UPDATE inventory_events
           SET applied_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ? AND applied_at IS NULL`,
        )
        .bind(reversalId),
      itemStatement(db, "id", scan.itemId),
      db.prepare("SELECT id FROM inventory_events WHERE reverts_event_id = ?").bind(scanId),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message.includes("CHECK constraint failed")) {
      throw new PantryError(
        "Undoing this scan would take stock below zero",
        409,
        "negative_inventory",
      );
    }

    throw error;
  }

  const { item } = lookupFrom(results, 3, 4);
  // SAFETY: The last statement projects exactly IdRow.
  const reversal = batchResult(results, 4).results[0] as IdRow | undefined;

  if (!item) {
    throw new Error("Undone item could not be reloaded");
  }

  if (!reversal) {
    throw new PantryError(
      "Only the newest station scan can be undone, and not after a count has covered it",
      409,
      "scan_not_undoable",
    );
  }

  return { item, eventId: reversal.id, idempotentReplay: changes(batchResult(results, 0)) === 0 };
}

/**
 * Patch supplied metadata only. A non-null quantity is an absolute correction:
 * compare against expectedQuantity (or the count read at command start for older
 * callers), then write metadata, stock, and its journal entry atomically. Any
 * supplied count, including an unchanged one, records when it was confirmed.
 */
export async function linkItem(
  db: D1Database,
  itemId: string,
  patch: ItemLinkPatch,
): Promise<PantryItem> {
  const existing = await getItem(db, itemId);

  if (!existing) {
    throw new PantryError("Inventory item not found", 404, "item_not_found");
  }

  // Only explicitly supplied fields belong to this patch. In particular, linking
  // metadata must never write quantity or restore unrelated fields from a read.
  const assignments: string[] = [];
  const values: (string | number | null)[] = [];

  const set = (column: string, value: string | number | null): void => {
    assignments.push(`${column} = ?`);
    values.push(value);
  };

  if (patch.name !== undefined) {
    set("name", patch.name);
  }

  if (patch.unit !== null && patch.unit !== undefined) {
    set("unit", patch.unit);
  }

  if (patch.targetQuantity !== null && patch.targetQuantity !== undefined) {
    set("target_quantity", patch.targetQuantity);
  }

  if (patch.rfidUid !== undefined) {
    set("rfid_uid", patch.rfidUid);
  }

  if (patch.catalogProvider !== undefined) {
    set("catalog_provider", patch.catalogProvider);
  }

  if (patch.providerItemId !== undefined) {
    set("provider_item_id", patch.providerItemId);
  }

  const expectedQuantity = patch.expectedQuantity ?? existing.quantity;
  const correctedQuantity = patch.quantity;
  const correctingQuantity = correctedQuantity !== null && correctedQuantity !== undefined;

  if (correctingQuantity) {
    set("quantity", correctedQuantity);
    // An expression, not a bound value: the positional values below stay aligned.
    assignments.push(
      "counted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
      "count_doubted_at = NULL",
    );
  }

  assignments.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  values.push(itemId);

  if (correctingQuantity) {
    values.push(expectedQuantity);
  }

  let updated: PantryItem | undefined;

  try {
    const statements: D1PreparedStatement[] = [];

    if (correctingQuantity) {
      // The event and update have the same compare-and-set condition and execute
      // in one D1 transaction. A stale correction writes neither one. Compute the
      // delta from the matched database row, not an unprotected earlier snapshot.
      statements.push(
        db
          .prepare(
            `INSERT INTO inventory_events
              (id, item_id, delta, source, reason, applied_at)
             SELECT ?, id, ? - quantity, 'admin', 'dashboard setup',
                    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             FROM items
             WHERE id = ? AND quantity = ? AND quantity != ?`,
          )
          .bind(
            `evt-${crypto.randomUUID()}`,
            patch.quantity,
            itemId,
            expectedQuantity,
            patch.quantity,
          ),
      );
    }

    statements.push(
      db
        .prepare(
          `UPDATE items SET ${assignments.join(", ")}
           WHERE id = ?${correctingQuantity ? " AND quantity = ?" : ""}`,
        )
        .bind(...values),
      itemStatement(db, "id", itemId),
    );
    const results = await db.batch(statements);

    if (changes(batchResult(results, -2)) === 0) {
      throw new PantryError(
        "Inventory changed before this correction completed. Refresh the pantry and try again.",
        409,
        "inventory_conflict",
      );
    }

    // SAFETY: The last statement is itemStatement, which projects exactly PantryItem.
    updated = batchResult(results, -1).results[0] as PantryItem | undefined;
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE")) {
      throw new PantryError("That RFID tag is already linked to another item", 409, "tag_in_use");
    }

    // Validate the effective provider pair inside the transaction, so concurrent
    // linking/clearing cannot invalidate a check made against an earlier read.
    if (
      error instanceof Error &&
      error.message.includes("CHECK constraint failed") &&
      error.message.includes("catalog_provider")
    ) {
      throw new PantryError(
        "Catalog provider and provider item ID must be linked or cleared together",
        422,
        "incomplete_catalog_link",
      );
    }

    throw error;
  }

  if (!updated) {
    throw new Error("Linked item could not be reloaded");
  }

  return updated;
}

function itemsStatement(db: D1Database, scope: "all" | "low" = "all"): D1PreparedStatement {
  return db.prepare(
    `SELECT ${itemColumns}
     FROM items
     ${scope === "low" ? "WHERE quantity < target_quantity" : ""}
     ORDER BY
       CASE WHEN quantity < target_quantity THEN 0 ELSE 1 END,
       name COLLATE NOCASE,
       id
     LIMIT ${maxItems}`,
  );
}

/**
 * SQL condition: the station scan `events` is the one that can still be undone. It is
 * the newest station scan, nothing has undone it, and no count has covered it since,
 * so reversing its delta cannot double-correct stock.
 */
function undoableScan(events: string): string {
  return `${events}.source = 'device'
    AND ${events}.reverts_event_id IS NULL
    AND ${events}.applied_at IS NOT NULL
    AND ${events}.absorbed_by_count_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM inventory_events AS undone WHERE undone.reverts_event_id = ${events}.id)
    AND NOT EXISTS (
      SELECT 1 FROM inventory_events AS newer
      WHERE newer.source = 'device'
        AND newer.rowid != ${events}.rowid
        AND (newer.created_at, newer.rowid) > (${events}.created_at, ${events}.rowid)
    )
    AND COALESCE((SELECT counted_at FROM items WHERE id = ${events}.item_id), '')
        <= COALESCE(${events}.occurred_at, ${events}.created_at)`;
}

function activityStatement(db: D1Database, limit: number): D1PreparedStatement {
  return db
    .prepare(
      `SELECT
         inventory_events.id AS eventId,
         inventory_events.item_id AS itemId,
         items.name AS itemName,
         items.rfid_uid AS rfidUid,
         inventory_events.delta,
         inventory_events.source,
         inventory_events.reason,
         inventory_events.device_id AS deviceId,
         inventory_events.created_at AS createdAt,
         inventory_events.occurred_at AS occurredAt,
         inventory_events.absorbed_by_count_at IS NOT NULL AS alreadyCounted,
         (${undoableScan("inventory_events")}) AS undoable
       FROM inventory_events
       JOIN items ON items.id = inventory_events.item_id
       WHERE inventory_events.applied_at IS NOT NULL
       ORDER BY inventory_events.created_at DESC
       LIMIT ?`,
    )
    .bind(limit);
}

function activityFrom(rows: ActivityRow[]): InventoryActivity[] {
  return rows.map((row) => ({
    ...row,
    alreadyCounted: row.alreadyCounted === 1,
    undoable: row.undoable === 1,
  }));
}

function summarize(items: PantryItem[]): PantrySnapshot["summary"] {
  const low = items.filter((item) => item.quantity < item.targetQuantity);

  return {
    itemCount: items.length,
    lowStockCount: low.length,
    unitsNeeded: low.reduce((sum, item) => sum + item.targetQuantity - item.quantity, 0),
  };
}

/** Items and totals, without the change history unless `activity` asks for some. */
export async function getInventory(
  db: D1Database,
  activity: number,
): Promise<Pick<PantrySnapshot, "generatedAt" | "summary" | "items" | "recentActivity">> {
  const generatedAt = new Date().toISOString();

  const results = await db.batch<PantryItem | ActivityRow>([
    itemsStatement(db),
    ...(activity > 0 ? [activityStatement(db, activity)] : []),
  ]);

  // SAFETY: D1 batch preserves statement order, and itemsStatement projects PantryItem.
  const items = batchResult(results, 0).results as PantryItem[];
  // SAFETY: The second statement, when present, projects exactly ActivityRow.
  const recent = (results[1]?.results ?? []) as ActivityRow[];

  return {
    generatedAt,
    summary: summarize(items),
    items,
    recentActivity: activityFrom(recent),
  };
}

async function readQueue(db: D1Database, view: "dashboard" | "export") {
  const generatedAt = new Date();

  const queryResults = await db.batch<PantryItem | ActivityRow | LatestChangeRow>([
    itemsStatement(db, view === "export" ? "low" : "all"),
    // The latest change that moved stock explains why each queued item is low.
    db.prepare(
      `SELECT
         events.item_id AS itemId,
         events.delta,
         events.source,
         events.reason,
         COALESCE(events.occurred_at, events.created_at) AS createdAt
       FROM items
       JOIN inventory_events AS events ON events.rowid = (
         SELECT rowid
         FROM inventory_events
         WHERE item_id = items.id
           AND applied_at IS NOT NULL
           AND absorbed_by_count_at IS NULL
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1
       )
       WHERE items.quantity < items.target_quantity`,
    ),
    ...(view === "dashboard" ? [activityStatement(db, 30)] : []),
  ]);

  // SAFETY: D1 batch preserves statement order; the first SELECT uses itemColumns,
  // whose aliases and database columns exactly match PantryItem.
  const items = batchResult(queryResults, 0).results as PantryItem[];
  // SAFETY: The second SELECT projects exactly LatestChangeRow's columns and aliases.
  const latestChanges = batchResult(queryResults, 1).results as LatestChangeRow[];

  const lastChangeByItem = new Map(
    latestChanges.map(({ itemId, ...change }) => [itemId, change] as const),
  );

  const shoppingQueue: ShoppingNeed[] = items
    .filter((item) => item.quantity < item.targetQuantity)
    .map((item) => ({
      itemId: item.id,
      name: item.name,
      unit: item.unit,
      quantityNeeded: item.targetQuantity - item.quantity,
      quantity: item.quantity,
      targetQuantity: item.targetQuantity,
      catalogProvider: item.catalogProvider,
      providerItemId: item.providerItemId,
      countedAt: item.countedAt,
      countDoubtedAt: item.countDoubtedAt,
      countStatus: countStatus(item, generatedAt),
      lastChange: lastChangeByItem.get(item.id) ?? null,
    }));

  // SAFETY: Only the dashboard requests a third statement, which projects ActivityRow.
  const recentActivity =
    view === "dashboard" ? activityFrom(batchResult(queryResults, 2).results as ActivityRow[]) : [];

  return { generatedAt, items, shoppingQueue, recentActivity };
}

export async function getShoppingQueue(db: D1Database): Promise<ShoppingNeed[]> {
  return (await readQueue(db, "export")).shoppingQueue;
}

export async function getSnapshot(db: D1Database): Promise<PantrySnapshot> {
  const { generatedAt, items, shoppingQueue, recentActivity } = await readQueue(db, "dashboard");

  return {
    generatedAt: generatedAt.toISOString(),
    summary: summarize(items),
    items,
    shoppingQueue,
    recentActivity,
  };
}

export async function assertDatabaseHealthy(db: D1Database): Promise<void> {
  await db.prepare("SELECT 1 AS healthy").first();
}

export async function pruneInventoryEvents(
  db: D1Database,
  retentionDays = 90,
): Promise<RetentionReport> {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new Error("Invalid inventory event retention period");
  }

  // One bound value for both statements: an event is archived exactly when it is deleted.
  // Comparing the stored ISO text directly lets SQLite use idx_events_created.
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  const results = await db.batch<CountRow>([
    db
      .prepare(
        `INSERT OR IGNORE INTO event_tombstones
          (id, item_id, delta, source, reason, device_id)
         SELECT id, item_id, delta, source, reason, device_id
         FROM inventory_events
         WHERE created_at < ?`,
      )
      .bind(cutoff),
    db
      .prepare(
        `DELETE FROM inventory_events
         WHERE created_at < ?`,
      )
      .bind(cutoff),
    db.prepare("SELECT COUNT(*) AS count FROM event_tombstones"),
  ]);

  return {
    removed: changes(batchResult(results, 1)),
    tombstoneCount: batchResult(results, 2).results[0]?.count ?? 0,
  };
}
