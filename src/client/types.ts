export type View = "pantry" | "queue" | "activity";

export type {
  PantryItem as InventoryItem,
  ShoppingNeed as ShoppingItem,
  InventoryActivity as ActivityEvent,
  PantrySnapshot,
} from "../shared/pantry";

/** Matches Worker `dashboardLinkItemSchema` write fields. An absent field is left as it is. */
export type LinkItemInput = {
  rfidUid: string;
  name?: string;
  unit?: string | null;
  onHand: number | null;
  expectedQuantity?: number;
  target?: number | null;
  catalogProvider?: string | null;
  providerItemId?: string | null;
};
