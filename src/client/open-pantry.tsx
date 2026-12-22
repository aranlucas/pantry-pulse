import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import {
  confirmCount,
  createAdjuster,
  fetchSnapshot,
  isAuthError,
  isUncertainWrite,
  linkItem,
} from "./api";
import { Dashboard } from "./dashboard";
import { errorMessage } from "./format";
import { LinkItemEditor } from "./link-item-editor";
import { scrollDashboardToView } from "./motion";
import type { InventoryItem, LinkItemInput, PantrySnapshot, ShoppingItem, View } from "./types";

const uncertainWrite =
  "Pantry Pulse couldn't tell whether that was saved. Check the count and tap again if needed; a retry never applies twice.";

type OpenPantryProps = {
  initialSnapshot: PantrySnapshot;
  isCurrent: () => boolean;
  onLock: (error?: string) => void;
};

export function OpenPantry({ initialSnapshot, isCurrent, onLock }: OpenPantryProps): ReactNode {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [expandedItemId, setExpandedItemId] = useState(initialSnapshot.items[0]?.id ?? null);
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<View>("pantry");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // One per session: OpenPantry remounts after sign-in, so event IDs never cross sessions.
  const [adjuster] = useState(() => createAdjuster());
  const revision = useRef(0);

  function reportError(cause: unknown, message: string): void {
    if (isAuthError(cause)) {
      onLock(errorMessage(cause, "Sign in to access this pantry."));
    } else {
      setError(message);
    }
  }

  async function reload(failureMessage?: string): Promise<void> {
    const request = ++revision.current;

    try {
      const next = await fetchSnapshot();
      adjuster.settle(next);

      if (!isCurrent() || request !== revision.current) {
        return;
      }

      setSnapshot(next);
      setExpandedItemId((id) =>
        next.items.some((item) => item.id === id) ? id : (next.items[0]?.id ?? null),
      );
    } catch (cause) {
      if (!isCurrent() || request !== revision.current) {
        return;
      }

      reportError(cause, failureMessage ?? errorMessage(cause, "Could not refresh the pantry."));
    }
  }

  async function refresh(): Promise<void> {
    if (refreshing) {
      return;
    }

    setRefreshing(true);
    setError(null);

    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  }

  // Station scans arrive while the dashboard sits in a background tab or a locked phone.
  const refreshWhenVisible = useEffectEvent(async () => {
    if (document.visibilityState === "visible" && !pendingItemId && !refreshing) {
      await reload();
    }
  });

  useEffect(() => {
    const onVisible = () => void refreshWhenVisible();
    document.addEventListener("visibilitychange", onVisible);

    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  async function updateCount(
    itemId: string,
    write: () => Promise<void>,
    success: string,
    failure: string,
    refreshFailure: string,
  ): Promise<void> {
    if (pendingItemId) {
      return;
    }

    revision.current += 1;
    setPendingItemId(itemId);
    setError(null);
    setNotice(null);

    try {
      await write();

      if (!isCurrent()) {
        return;
      }

      setNotice(success);
      await reload(refreshFailure);
    } catch (cause) {
      if (!isCurrent()) {
        return;
      }

      if (isUncertainWrite(cause)) {
        // The write may have been applied. Show the current count; repeating it is safe.
        setError(uncertainWrite);
        await reload(uncertainWrite);
      } else {
        reportError(cause, errorMessage(cause, failure));
      }
    } finally {
      setPendingItemId(null);
    }
  }

  function adjust(item: InventoryItem, delta: number): Promise<void> {
    return updateCount(
      item.id,
      () => adjuster.adjust(item.id, delta),
      `${item.name} ${delta > 0 ? "restocked" : "used"}.`,
      "The pantry count could not be updated.",
      "The count was saved, but the pantry could not refresh. Try again to refresh.",
    );
  }

  function confirm(item: ShoppingItem): Promise<void> {
    return updateCount(
      item.itemId,
      () => confirmCount(item.itemId, item.quantity),
      `${item.name} count confirmed.`,
      "The count could not be confirmed.",
      "The count was confirmed, but the pantry could not refresh. Try again to refresh.",
    );
  }

  async function saveLink(itemId: string, input: LinkItemInput): Promise<void> {
    revision.current += 1;
    setError(null);

    try {
      await linkItem(itemId, input);
    } catch (cause) {
      if (isCurrent() && isAuthError(cause)) {
        onLock(errorMessage(cause, "Sign in to access this pantry."));

        return;
      }

      throw cause;
    }

    if (!isCurrent()) {
      return;
    }

    setDrawerOpen(false);
    setNotice(`${input.name || "Item"} linked to the pantry station.`);
    await reload("The link was saved, but the pantry could not refresh. Try again to refresh.");
  }

  function navigate(view: View): void {
    setActiveView(view);
    scrollDashboardToView(view);
  }

  return (
    <>
      <Dashboard
        snapshot={snapshot}
        activeView={activeView}
        expandedItemId={expandedItemId}
        pendingItemId={pendingItemId}
        refreshing={refreshing}
        notice={notice}
        error={error}
        onAdjust={(item, delta) => void adjust(item, delta)}
        onConfirmCount={(item) => void confirm(item)}
        onLink={() => setDrawerOpen(true)}
        onLock={() => onLock()}
        onNavigate={navigate}
        onRetry={() => void refresh()}
        onToggle={(id) => setExpandedItemId((current) => (current === id ? null : id))}
      />
      {drawerOpen ? (
        <LinkItemEditor
          items={snapshot.items}
          onClose={() => setDrawerOpen(false)}
          onSave={saveLink}
        />
      ) : null}
    </>
  );
}
