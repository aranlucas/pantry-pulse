import { describe, expect, it } from "vitest";

import {
  canGoBack,
  deckOf,
  deckReducer,
  summarizeDeck,
  type Deck,
  type DeckAction,
} from "@/client/check-deck";
import type { InventoryItem } from "@/client/types";

function item(id: string, quantity: number): InventoryItem {
  return {
    id,
    name: id,
    unit: "can",
    quantity,
    targetQuantity: 2,
    rfidUid: null,
    catalogProvider: null,
    providerItemId: null,
    countedAt: null,
    countDoubtedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function play(...actions: DeckAction[]): Deck {
  return actions.reduce(deckReducer, deckOf([item("beans", 3), item("rice", 1), item("oats", 2)]));
}

const upcoming = (deck: Deck) => deck.cards.map((card) => card.item.id);

describe("pantry check deck", () => {
  it("counts an item only once its save is confirmed", () => {
    const answered = play({ type: "answer", quantity: 2 });

    expect(upcoming(answered)).toEqual(["rice", "oats"]);
    expect(summarizeDeck(answered)).toMatchObject({ checked: 0, saving: 1 });
    expect(summarizeDeck(deckReducer(answered, { type: "saved", item: item("beans", 2) }))).toEqual(
      {
        checked: 1,
        corrected: 1,
        skipped: 0,
        saving: 0,
      },
    );
  });

  it("puts a count that did not save at the end, never under the reader's thumb", () => {
    const deck = play(
      { type: "answer", quantity: 3 },
      { type: "returned", item: item("beans", 5), note: "Changed" },
    );

    expect(upcoming(deck)).toEqual(["rice", "oats", "beans"]);
    expect(deck.cards[2]).toMatchObject({ item: { quantity: 5 }, note: "Changed" });
    expect(summarizeDeck(deck)).toMatchObject({ checked: 0, saving: 0 });

    // The station moved the count to 5, so agreeing with 5 corrects nothing.
    const agreed = [
      { type: "skip" },
      { type: "skip" },
      { type: "answer", quantity: 5 },
      { type: "saved", item: item("beans", 5) },
    ] satisfies DeckAction[];

    expect(summarizeDeck(agreed.reduce<Deck>(deckReducer, deck))).toMatchObject({
      checked: 1,
      corrected: 0,
    });
  });

  it("reopens the previous answer at its saved count, but not while it is saving", () => {
    const saving = play({ type: "answer", quantity: 4 });
    expect(canGoBack(saving)).toBe(false);
    expect(deckReducer(saving, { type: "back" })).toBe(saving);

    const saved = { ...item("beans", 4), countedAt: "2026-12-22T10:00:00.000Z" };

    const reopened = deckReducer(deckReducer(saving, { type: "saved", item: saved }), {
      type: "back",
    });

    // The next save must expect 4, counted just now: what the pantry holds.
    expect(reopened.cards[0]).toMatchObject({ item: saved, before: 3 });

    // Leaving it alone keeps the correction that was already saved.
    expect(summarizeDeck(deckReducer(reopened, { type: "skip" }))).toEqual({
      checked: 1,
      corrected: 1,
      skipped: 0,
      saving: 0,
    });

    const undone = [
      { type: "answer", quantity: 3 },
      { type: "saved", item: item("beans", 3) },
    ] satisfies DeckAction[];

    expect(summarizeDeck(undone.reduce<Deck>(deckReducer, reopened))).toMatchObject({
      checked: 1,
      corrected: 0,
    });
  });
});
