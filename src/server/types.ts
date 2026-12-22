export type {
  InventoryActivity,
  InventorySource,
  PantryItem,
  PantrySnapshot,
  ShoppingNeed,
  ShoppingNeedChange,
} from "../shared/pantry";

export { countStatus } from "../shared/count-status";

export type McpAccess = "read" | "write";

export class PantryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "PantryError";
  }
}
