import { runAction } from "./run-action";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { countStatus } from "../shared/count-status";
import { AddItemDrawer } from "./add-item-drawer";
import {
  ApiError,
  createAdjuster,
  createItem,
  fetchSnapshot,
  isAuthError,
  isUncertainWrite,
  linkItem,
  recordCount,
  undoScan,
  type NewItem,
} from "./api";
import { saveCheckedCount, type CheckOutcome } from "./check-save";
import { Dashboard } from "./dashboard";
import { errorMessage } from "./format";
import { LinkItemEditor } from "./link-item-editor";
import { scrollDashboardToView } from "./motion";
import { PantryCheck } from "./pantry-check";
import type {
  ActivityEvent,
  InventoryItem,
  LinkItemInput,
  PantrySnapshot,
  ShoppingItem,
  View,
} from "./types";

const uncertainWrite =
  "Pantry Pulse couldn't tell whether that was saved. Check the count and tap again if needed; a retry never applies twice.";

type Panel = { type: "link" } | { type: "add" } | { type: "check"; items: InventoryItem[] };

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
  const [panel, setPanel] = useState<Panel | null>(null);
  // One per session: OpenPantry remounts after sign-in, so event IDs never cross sessions.
  const [adjuster] = useState(() => createAdjuster());
  const revision = useRef(0);
  const checkSaves = useRef(new Set<Promise<CheckOutcome>>());
  const now = new Date(snapshot.generatedAt);
  const unchecked = snapshot.items.filter((item) => countStatus(item, now) === "needs_check");

  function reportError(cause: unknown, message: string): void {
    if (isAuthError(cause)) {
      onLock(errorMessage(cause, "Sign in to access this pantry."));
    } else {
      setError(message);
    }
  }

  /** `clearError` drops the shown error once the fetched snapshot is applied. */
  async function reload(failureMessage?: string, clearError = false): Promise<void> {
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

      if (clearError) {
        setError(null);
      }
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
      // A fresh snapshot replaces a stale connection error. Other callers set errors themselves.
      await reload(undefined, true);
    }
  });

  useEffect(() => {
    const onVisible = () => runAction(refreshWhenVisible());
    document.addEventListener("visibilitychange", onVisible);

    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  async function updateCount(
    itemId: string,
    write: () => Promise<InventoryItem | void>,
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

  function undo(event: ActivityEvent): Promise<void> {
    return updateCount(
      event.itemId,
      () => undoScan(event.eventId),
      `Last ${event.itemName} scan undone.`,
      "The scan could not be undone.",
      "The scan was undone, but the pantry could not refresh. Try again to refresh.",
    );
  }

  function confirm(item: ShoppingItem): Promise<void> {
    return updateCount(
      item.itemId,
      () => recordCount(item.itemId, item.quantity),
      `${item.name} count confirmed.`,
      "The count could not be confirmed.",
      "The count was confirmed, but the pantry could not refresh. Try again to refresh.",
    );
  }

  async function saveLink(item: InventoryItem, input: LinkItemInput): Promise<void> {
    revision.current += 1;
    setError(null);

    try {
      await linkItem(item.id, input);
    } catch (cause) {
      if (isCurrent() && isAuthError(cause)) {
        onLock(errorMessage(cause, "Sign in to access this pantry."));

        return;
      }

      const conflict = cause instanceof ApiError && cause.code === "inventory_conflict";

      // The form's count is out of date, or the save went through unconfirmed.
      if (isCurrent() && (conflict || isUncertainWrite(cause))) {
        await reload();
      }

      if (conflict) {
        throw new Error(
          "Inventory changed before this correction completed. Close this form to see the new count, then try again.",
          { cause },
        );
      }

      throw cause;
    }

    if (!isCurrent()) {
      return;
    }

    setPanel(null);
    setNotice(`${input.name ?? item.name} linked to the pantry station.`);
    await reload("The link was saved, but the pantry could not refresh. Try again to refresh.");
  }

  async function addItem(item: NewItem): Promise<void> {
    revision.current += 1;
    setError(null);

    try {
      await createItem(item);
    } catch (cause) {
      if (isCurrent() && isAuthError(cause)) {
        onLock(errorMessage(cause, "Sign in to access this pantry."));

        return;
      }

      // An earlier try went through: show its item behind the form.
      if (isCurrent() && cause instanceof ApiError && cause.code === "item_exists") {
        await reload();
      }

      throw cause;
    }

    if (!isCurrent()) {
      return;
    }

    setPanel(null);
    setNotice(`${item.name} added.`);
    await reload("The item was added, but the pantry could not refresh. Try again to refresh.");
  }

  async function saveCheck(item: InventoryItem, quantity: number): Promise<CheckOutcome> {
    revision.current += 1;

    try {
      return await saveCheckedCount(item, quantity);
    } catch (cause) {
      if (isCurrent()) {
        onLock(errorMessage(cause, "Sign in to access this pantry."));
      }

      return { saved: false, item, note: "Sign in, then count it again" };
    }
  }

  async function trackCheck(item: InventoryItem, quantity: number): Promise<CheckOutcome> {
    const save = saveCheck(item, quantity);
    checkSaves.current.add(save);

    try {
      return await save;
    } finally {
      checkSaves.current.delete(save);
    }
  }

  /** Leave the check at once. A count still on its way can no longer return to the deck. */
  async function leaveCheck(next: Panel | null = null): Promise<void> {
    setPanel(next);
    const outcomes = await Promise.all(checkSaves.current);

    if (!isCurrent()) {
      return;
    }

    await reload();
    const lost = outcomes.flatMap((outcome) => (outcome.saved ? [] : [outcome.item.name]));

    if (lost.length && isCurrent()) {
      setError(`Not saved: ${lost.join(", ")}. Count again when you can.`);
    }
  }

  function navigate(view: View): void {
    setActiveView(view);
    scrollDashboardToView(view);
  }

  async function showQueue(): Promise<void> {
    navigate("queue");
    await leaveCheck();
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
        onAdjust={(item, delta) => runAction(adjust(item, delta))}
        onConfirmCount={(item) => runAction(confirm(item))}
        onUndo={(event) => runAction(undo(event))}
        checkCount={unchecked.length}
        onCheck={() => setPanel({ type: "check", items: unchecked })}
        onAdd={() => setPanel({ type: "add" })}
        onLink={() => setPanel({ type: "link" })}
        onLock={() => onLock()}
        onNavigate={navigate}
        onRetry={() => runAction(refresh())}
        onToggle={(id) => setExpandedItemId((current) => (current === id ? null : id))}
      />
      {panel?.type === "link" ? (
        <LinkItemEditor items={snapshot.items} onClose={() => setPanel(null)} onSave={saveLink} />
      ) : null}
      {panel?.type === "add" ? (
        <AddItemDrawer onClose={() => setPanel(null)} onSave={addItem} />
      ) : null}
      {panel?.type === "check" ? (
        <PantryCheck
          items={panel.items}
          queueCount={snapshot.shoppingQueue.length}
          onSave={trackCheck}
          onFinish={() => runAction(reload())}
          onClose={() => runAction(leaveCheck())}
          onAddItem={() => runAction(leaveCheck({ type: "add" }))}
          onShowQueue={() => runAction(showQueue())}
        />
      ) : null}
    </>
  );
}
