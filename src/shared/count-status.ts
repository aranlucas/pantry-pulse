import type { CountStatus, PantryItem } from "./pantry";

/**
 * A stated on-hand count older than this needs a fresh check. Two weeks keeps
 * one weekly restock review of slack and matches the roadmap's pilot window.
 */
export const countCheckAfterDays = 14;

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
