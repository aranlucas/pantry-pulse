import type { InventoryItem, LinkItemInput } from "./types";

export type LinkFormState = {
  rfidUid: string;
  name: string;
  unit: string;
  onHand: string;
  target: string;
  catalogProvider: string;
  providerItemId: string;
};

export const EMPTY_LINK_FORM: LinkFormState = {
  rfidUid: "",
  name: "",
  unit: "",
  onHand: "",
  target: "",
  catalogProvider: "",
  providerItemId: "",
};

export function formFromItem(item: InventoryItem | undefined): LinkFormState {
  if (!item) {
    return EMPTY_LINK_FORM;
  }

  return {
    rfidUid: item.rfidUid ?? "",
    name: item.name,
    unit: item.unit,
    onHand: String(item.quantity),
    target: String(item.targetQuantity),
    catalogProvider: item.catalogProvider ?? "",
    providerItemId: item.providerItemId ?? "",
  };
}

export function nullableInteger(value: string, label: string): number | null {
  if (!value.trim()) {
    return null;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${label} must be a whole number of zero or more.`);
  }

  return parsed;
}

export function quantityCorrection(
  value: string,
  originalQuantity: number | null,
): Pick<LinkItemInput, "onHand" | "expectedQuantity"> {
  const onHand = nullableInteger(value, "On hand");

  if (onHand === null || onHand === originalQuantity) {
    return { onHand: null };
  }

  return { onHand, expectedQuantity: originalQuantity ?? undefined };
}

/**
 * The tag plus only what the form changed since it opened with `item`. Sending the
 * rest would restore values that someone else has changed in the meantime.
 */
export function linkChanges(form: LinkFormState, item: InventoryItem): LinkItemInput {
  const name = form.name.trim();
  const unit = form.unit.trim();
  const target = nullableInteger(form.target, "Target");
  const catalogProvider = form.catalogProvider.trim() || null;
  const providerItemId = form.providerItemId.trim() || null;

  return {
    ...quantityCorrection(form.onHand, item.quantity),
    rfidUid: form.rfidUid.trim(),
    ...(name !== item.name && { name }),
    ...(unit !== item.unit && { unit: unit || null }),
    ...(target !== item.targetQuantity && { target }),
    // Provider and ID only make sense together, so a change to one sends both.
    ...((catalogProvider !== item.catalogProvider || providerItemId !== item.providerItemId) && {
      catalogProvider,
      providerItemId,
    }),
  };
}
