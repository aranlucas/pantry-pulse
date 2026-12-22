import type { InventoryItem } from "./types";

/**
 * An item waiting to be counted. `before` is the pantry's count before anyone answered,
 * and `counted` says this check already saved a count that Back reopened.
 */
export type Card = {
  item: InventoryItem;
  before: number;
  note: string | null;
  counted: boolean;
};

export type Answer = Card & { after: number; outcome: "saving" | "saved" | "skipped" };

/** `cards[0]` is on screen; `answers` runs oldest to newest. */
export type Deck = { cards: Card[]; answers: Answer[] };

export type DeckAction =
  | { type: "answer"; quantity: number }
  | { type: "skip" }
  | { type: "back" }
  | { type: "saved"; item: InventoryItem }
  | { type: "returned"; item: InventoryItem; note: string };

export function deckOf(items: InventoryItem[]): Deck {
  return {
    cards: items.map((item) => ({ item, before: item.quantity, note: null, counted: false })),
    answers: [],
  };
}

export function canGoBack({ answers }: Deck): boolean {
  const last = answers.at(-1);

  return last !== undefined && last.outcome !== "saving";
}

export function deckReducer(deck: Deck, action: DeckAction): Deck {
  const [card, ...rest] = deck.cards;

  switch (action.type) {
    case "answer":
      return card
        ? {
            cards: rest,
            answers: [...deck.answers, { ...card, after: action.quantity, outcome: "saving" }],
          }
        : deck;

    case "skip":
      return card
        ? {
            cards: rest,
            answers: [
              ...deck.answers,
              {
                ...card,
                after: card.item.quantity,
                // Leaving a reopened card keeps the count it already saved.
                outcome: card.counted ? "saved" : "skipped",
              },
            ],
          }
        : deck;

    case "back": {
      const last = deck.answers.at(-1);

      if (!last || last.outcome === "saving") {
        return deck;
      }

      const { item, before, outcome } = last;

      return {
        cards: [{ item, before, note: null, counted: outcome === "saved" }, ...deck.cards],
        answers: deck.answers.slice(0, -1),
      };
    }

    case "saved":
      return {
        ...deck,
        answers: deck.answers.map((answer) =>
          answer.item.id === action.item.id
            ? { ...answer, item: action.item, outcome: "saved" }
            : answer,
        ),
      };

    case "returned": {
      const answer = deck.answers.find(({ item }) => item.id === action.item.id);

      if (!answer) {
        return deck;
      }

      // To the end of the deck: the card under someone's thumb must never change.
      return {
        cards: [
          ...deck.cards,
          {
            item: action.item,
            before: action.item.quantity,
            note: action.note,
            counted: false,
          },
        ],
        answers: deck.answers.filter((other) => other !== answer),
      };
    }

    default:
      return deck;
  }
}

export function summarizeDeck({ answers }: Deck) {
  const saved = answers.filter(({ outcome }) => outcome === "saved");

  return {
    checked: saved.length,
    corrected: saved.filter(({ before, after }) => before !== after).length,
    skipped: answers.filter(({ outcome }) => outcome === "skipped").length,
    saving: answers.filter(({ outcome }) => outcome === "saving").length,
  };
}
