import { runAction } from "./run-action";
import { AlertCircle } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { z } from "zod";

import type { NewItem } from "./api";
import { Spinner } from "./chrome";
import { Drawer } from "./drawer";
import { errorMessage } from "./format";
import { nullableInteger } from "./link-form";

const fieldSchema = z.string().trim().catch("");

type AddItemDrawerProps = {
  onClose: () => void;
  onSave: (item: NewItem) => Promise<void>;
};

export function AddItemDrawer({ onClose, onSave }: AddItemDrawerProps): ReactNode {
  // One ID per form: saving again after a lost response cannot add the item twice.
  const [id] = useState(() => `itm-${crypto.randomUUID()}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (busy) {
      return;
    }

    const form = new FormData(event.currentTarget);

    const text = (field: string) => fieldSchema.parse(form.get(field));

    setBusy(true);
    setError(null);

    try {
      await onSave({
        id,
        name: text("name"),
        unit: text("unit") || "item",
        quantity: nullableInteger(text("quantity"), "On hand") ?? 0,
        targetQuantity: nullableInteger(text("target"), "Target") ?? 1,
      });
    } catch (cause) {
      setError(errorMessage(cause, "The item could not be added."));
      setBusy(false);
    }
  }

  return (
    <Drawer
      id="add-item"
      eyebrow="New on the shelf"
      title="Add an item"
      intro="Count what is there now and how many you like to keep. You can link a tag later."
      busy={busy}
      onClose={onClose}
    >
      <form className="link-form" onSubmit={(event) => runAction(submit(event))}>
        <div className="field-group">
          <label htmlFor="new-name">Item name</label>
          <input
            data-first-field
            id="new-name"
            name="name"
            placeholder="Oat milk"
            autoComplete="off"
            maxLength={120}
            required
            disabled={busy}
          />
        </div>
        <div className="field-group">
          <label htmlFor="new-unit">Unit</label>
          <input
            id="new-unit"
            name="unit"
            placeholder="carton"
            autoComplete="off"
            autoCapitalize="none"
            maxLength={32}
            disabled={busy}
          />
        </div>
        <div className="form-grid-two">
          <div className="field-group">
            <label htmlFor="new-quantity">On hand</label>
            <input
              id="new-quantity"
              name="quantity"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              defaultValue="1"
              required
              disabled={busy}
            />
          </div>
          <div className="field-group">
            <label htmlFor="new-target">Target</label>
            <input
              id="new-target"
              name="target"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              defaultValue="1"
              required
              disabled={busy}
            />
          </div>
        </div>
        {error ? (
          <p className="form-error" role="alert">
            <AlertCircle size={17} strokeWidth={1.9} aria-hidden="true" />
            {error}
          </p>
        ) : null}
        <div className="drawer-actions">
          <button className="secondary-button" type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? <Spinner label="Adding item" /> : "Add item"}
          </button>
        </div>
      </form>
    </Drawer>
  );
}
