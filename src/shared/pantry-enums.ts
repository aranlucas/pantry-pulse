import { z } from "zod";

export const inventorySourceSchema = z.enum(["admin", "device", "mcp"]);

export const countStatusSchema = z.enum(["counted", "needs_check"]);
