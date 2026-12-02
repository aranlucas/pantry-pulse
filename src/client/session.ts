import {
  fetchSnapshot,
  isAuthError,
  openSession,
  tabHeaders,
  type DashboardCredential,
} from "./api";
import { errorMessage } from "./format";
import type { PantrySnapshot } from "./types";

export type ReadySession = {
  phase: "ready";
  tabId: string;
  credential: DashboardCredential;
  snapshot: PantrySnapshot;
};

export type InitialSession = ReadySession | { phase: "locked"; error?: string };

// The tab ID selects a session. Its signed proof is held in an HttpOnly cookie.
const tabKey = "pantry-pulse-tab";
const legacyKey = "pantry-pulse-admin-token";

export function rememberTab(tabId: string | null): void {
  try {
    if (tabId === null) {
      window.sessionStorage.removeItem(tabKey);
    } else {
      window.sessionStorage.setItem(tabKey, tabId);
    }

    window.sessionStorage.removeItem(legacyKey);
  } catch {
    // The current page can still use its session if storage is disabled.
  }
}

export async function unlockPantry(token: string): Promise<ReadySession> {
  const { tabId, snapshot } = await openSession(token);

  if (navigator.cookieEnabled && window.isSecureContext) {
    rememberTab(tabId);

    return { phase: "ready", tabId, credential: tabHeaders(tabId), snapshot };
  }

  rememberTab(null);

  return { phase: "ready", tabId, credential: token, snapshot };
}

export async function restoreSession(): Promise<InitialSession> {
  let tabId: string | null;
  let legacyToken: string | null;

  try {
    tabId = window.sessionStorage.getItem(tabKey);
    legacyToken = window.sessionStorage.getItem(legacyKey);
  } catch {
    return { phase: "locked" };
  }

  try {
    if (tabId) {
      const credential = tabHeaders(tabId);
      const snapshot = await fetchSnapshot(credential);

      if (legacyToken) {
        rememberTab(tabId);
      }

      return { phase: "ready", tabId, credential, snapshot };
    }

    if (legacyToken) {
      return await unlockPantry(legacyToken);
    }

    return { phase: "locked" };
  } catch (cause) {
    if (isAuthError(cause)) {
      rememberTab(null);
    }

    return { phase: "locked", error: errorMessage(cause, "Could not reopen the pantry.") };
  }
}
