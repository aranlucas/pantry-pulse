import { AlertCircle } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

import { Spinner } from "./chrome";
import { Drawer } from "./drawer";
import type { LinkFormState } from "./link-form";
import type { InventoryItem } from "./types";

type LinkTagDrawerProps = {
  items: InventoryItem[];
  targetItemId: string;
  form: LinkFormState;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onFormChange: (field: keyof LinkFormState, value: string) => void;
  onTargetChange: (itemId: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

export function LinkTagDrawer({
  items,
  targetItemId,
  form,
  busy,
  error,
  onClose,
  onFormChange,
  onTargetChange,
  onSubmit,
}: LinkTagDrawerProps): ReactNode {
  return (
    <Drawer
      id="link"
      eyebrow="Setup"
      title="Link a tag"
      intro="Connect an RFID tag to an item and keep its shopping details nearby."
      busy={busy}
      onClose={onClose}
    >
      <form className="link-form" onSubmit={onSubmit}>
        <div className="field-group">
          <label htmlFor="link-item">Pantry item</label>
          {items.length ? (
            <select
              id="link-item"
              value={targetItemId}
              onChange={(event) => onTargetChange(event.target.value)}
              disabled={busy}
              autoComplete="off"
            >
              {items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          ) : (
            <p className="field-hint">Add an item before linking its tag.</p>
          )}
        </div>
        <div className="field-group">
          <label htmlFor="tag-uid">Tag UID</label>
          <input
            data-first-field
            id="tag-uid"
            name="rfidUid"
            value={form.rfidUid}
            onChange={(event) => onFormChange("rfidUid", event.target.value)}
            placeholder="04 A1 B2 C3 D4"
            autoComplete="off"
            spellCheck={false}
            required
            disabled={busy}
          />
        </div>
        <div className="field-group">
          <label htmlFor="item-name">Item name</label>
          <input
            id="item-name"
            name="name"
            value={form.name}
            onChange={(event) => onFormChange("name", event.target.value)}
            placeholder="Oat milk"
            autoComplete="off"
            disabled={busy}
            required
          />
        </div>
        <div className="form-grid-two">
          <div className="field-group">
            <label htmlFor="item-unit">Unit</label>
            <input
              id="item-unit"
              name="unit"
              value={form.unit}
              onChange={(event) => onFormChange("unit", event.target.value)}
              placeholder="cartons"
              autoComplete="off"
              disabled={busy}
            />
          </div>
          <div className="field-group">
            <label htmlFor="item-on-hand">On hand</label>
            <input
              id="item-on-hand"
              name="onHand"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              value={form.onHand}
              onChange={(event) => onFormChange("onHand", event.target.value)}
              placeholder="2"
              autoComplete="off"
              disabled={busy}
            />
          </div>
        </div>
        <div className="form-grid-two">
          <div className="field-group">
            <label htmlFor="item-target">Target</label>
            <input
              id="item-target"
              name="target"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              value={form.target}
              onChange={(event) => onFormChange("target", event.target.value)}
              placeholder="6"
              autoComplete="off"
              disabled={busy}
            />
          </div>
          <div className="field-group">
            <label htmlFor="catalog-provider">Catalog provider</label>
            <input
              id="catalog-provider"
              name="catalogProvider"
              value={form.catalogProvider}
              onChange={(event) => onFormChange("catalogProvider", event.target.value)}
              placeholder="Optional"
              autoComplete="off"
              disabled={busy}
            />
          </div>
        </div>
        <div className="field-group">
          <label htmlFor="provider-item-id">Provider item ID</label>
          <input
            id="provider-item-id"
            name="providerItemId"
            value={form.providerItemId}
            onChange={(event) => onFormChange("providerItemId", event.target.value)}
            placeholder="Optional catalog reference"
            autoComplete="off"
            disabled={busy}
          />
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
          <button className="primary-button" type="submit" disabled={busy || !items.length}>
            {busy ? <Spinner label="Saving item" /> : "Save item"}
          </button>
        </div>
      </form>
    </Drawer>
  );
}
