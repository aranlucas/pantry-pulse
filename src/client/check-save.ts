import { ApiError, fetchSnapshot, isAuthError, isUncertainWrite, recordCount } from "./api";
import type { InventoryItem } from "./types";

/** Either way `item` is what the pantry holds now, so a later count can expect it. */
export type CheckOutcome =
  | { saved: true; item: InventoryItem }
  | { saved: false; item: InventoryItem; note: string };

/**
 * Save one count from the pantry check, or say what the item looks like now.
 * Throws only when the session has ended.
 */
export async function saveCheckedCount(
  item: InventoryItem,
  quantity: number,
): Promise<CheckOutcome> {
  try {
    return { saved: true, item: await recordCount(item.id, quantity, item.quantity) };
  } catch (cause) {
    if (isAuthError(cause)) {
      throw cause;
    }

    const latest = await fetchSnapshot().then(
      ({ items }) => items.find(({ id }) => id === item.id),
      () => null,
    );

    // The response was lost, but a new count is there. After a definite rejection,
    // the same quantity can only be someone else's change.
    if (
      isUncertainWrite(cause) &&
      latest?.quantity === quantity &&
      latest.countedAt !== item.countedAt &&
      latest.countDoubtedAt === null
    ) {
      return { saved: true, item: latest };
    }

    const changed = cause instanceof ApiError && cause.status === 409;

    return {
      saved: false,
      item: latest ?? item,
      note: changed ? "Changed while you were counting" : "That count was not saved",
    };
  }
}
