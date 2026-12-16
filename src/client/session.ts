import { ApiError, fetchSnapshot } from "./api";
import { errorMessage } from "./format";
import type { PantrySnapshot } from "./types";

export type InitialSession =
  | { phase: "ready"; snapshot: PantrySnapshot }
  | { phase: "locked"; error?: string };

export async function restoreSession(): Promise<InitialSession> {
  try {
    window.sessionStorage.removeItem("pantry-pulse-admin-token");
    window.sessionStorage.removeItem("pantry-pulse-tab");
  } catch {
    // Browser storage is optional. Only the HttpOnly cookie authenticates requests.
  }

  try {
    return { phase: "ready", snapshot: await fetchSnapshot() };
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      return window.location.search.includes("signin=failed")
        ? { phase: "locked", error: "Sign-in failed. Check that your account has pantry access." }
        : { phase: "locked" };
    }

    return { phase: "locked", error: errorMessage(cause, "Could not reopen the pantry.") };
  }
}
