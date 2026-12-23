import { runAction } from "./run-action";
import { useState, type FormEvent, type ReactNode } from "react";
import { errorMessage } from "./format";
import { formFromItem, nullableInteger, quantityCorrection } from "./link-form";
import { LinkTagDrawer } from "./link-tag-drawer";
import type { InventoryItem, LinkItemInput } from "./types";

type EditorProps = {
  items: InventoryItem[];
  onClose: () => void;
  onSave: (itemId: string, input: LinkItemInput) => Promise<void>;
};

function draftFor(item?: InventoryItem) {
  return {
    itemId: item?.id ?? "",
    originalQuantity: item?.quantity ?? null,
    form: formFromItem(item),
  };
}

export function LinkItemEditor({ items, onClose, onSave }: EditorProps): ReactNode {
  const [draft, setDraft] = useState(() =>
    draftFor(items.find((item) => !item.rfidUid) ?? items[0]),
  );

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (busy) {
      return;
    }

    if (!draft.itemId) {
      setError("Choose a pantry item before linking a tag.");

      return;
    }

    const { form } = draft;

    if (!form.rfidUid.trim()) {
      setError("Enter the RFID tag UID.");

      return;
    }

    setBusy(true);
    setError(null);

    try {
      await onSave(draft.itemId, {
        ...quantityCorrection(form.onHand, draft.originalQuantity),
        target: nullableInteger(form.target, "Target"),
        rfidUid: form.rfidUid.trim(),
        name: form.name.trim(),
        unit: form.unit.trim(),
        catalogProvider: form.catalogProvider.trim(),
        providerItemId: form.providerItemId.trim(),
      });
    } catch (cause) {
      setError(errorMessage(cause, "The tag could not be linked."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <LinkTagDrawer
      items={items}
      targetItemId={draft.itemId}
      form={draft.form}
      busy={busy}
      error={error}
      onClose={onClose}
      onTargetChange={(id) => {
        setDraft(draftFor(items.find((item) => item.id === id)));
        setError(null);
      }}
      onFormChange={(field, value) =>
        setDraft((current) => ({ ...current, form: { ...current.form, [field]: value } }))
      }
      onSubmit={(event) => runAction(submit(event))}
    />
  );
}
