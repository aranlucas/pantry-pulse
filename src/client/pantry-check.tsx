import { runAction } from "./run-action";
import { Minus, Plus, Undo2, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useEffectEvent, useReducer, useRef, useState } from "react";

import { canGoBack, deckOf, deckReducer, summarizeDeck, type Card, type Deck } from "./check-deck";
import type { CheckOutcome } from "./check-save";
import { Spinner } from "./chrome";
import { formatDate, formatNumber } from "./format";
import { ItemIcon } from "./inventory";
import type { InventoryItem } from "./types";
import { useModal } from "./use-modal";

type PantryCheckProps = {
  items: InventoryItem[];
  queueCount: number;
  onSave: (item: InventoryItem, quantity: number) => Promise<CheckOutcome>;
  onFinish: () => void;
  onClose: () => void;
  onAddItem: () => void;
  onShowQueue: () => void;
};

// Longer than a double tap, so a second tap cannot confirm a card nobody has read.
const cardGuardMs = 300;

const largestCount = 100_000;

function plural(count: number, noun: string): string {
  return `${formatNumber(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** Without this, focus drops to the page body once the last card is gone. */
function focusOnMount(heading: HTMLHeadingElement | null): void {
  heading?.focus({ preventScroll: true });
}

type JarsProps = { deck: Deck };

function Jars({ deck }: JarsProps): ReactNode {
  return (
    <div className="check-jars" aria-hidden="true">
      {deck.answers.map(({ item, outcome, before, after }) => (
        <span
          className={`jar is-${outcome === "saved" && before !== after ? "corrected" : outcome}`}
          key={item.id}
        />
      ))}
      {deck.cards.map(({ item }, index) => (
        <span className={index === 0 ? "jar is-current" : "jar"} key={item.id} />
      ))}
    </div>
  );
}

type CheckCardProps = {
  card: Card;
  onAnswer: (quantity: number) => void;
  onSkip: () => void;
};

function CheckCard({ card: { item, note, counted }, onAnswer, onSkip }: CheckCardProps): ReactNode {
  const [draft, setDraft] = useState(String(item.quantity));
  const [armed, setArmed] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const count = /^\d+$/.test(draft) && Number(draft) <= largestCount ? Number(draft) : null;

  useEffect(() => {
    confirmRef.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setArmed(true), cardGuardMs);

    return () => window.clearTimeout(timer);
  }, []);

  function step(delta: number): void {
    setDraft(String(Math.min(largestCount, Math.max(0, (count ?? item.quantity) + delta))));
  }

  return (
    <form
      className="check-card"
      onSubmit={(event) => {
        event.preventDefault();

        if (armed && count !== null) {
          onAnswer(count);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          step(event.key === "ArrowUp" ? 1 : -1);
        }
      }}
    >
      <span className="check-icon" aria-hidden="true">
        <ItemIcon name={item.name} />
      </span>
      <h2 id="check-item">{item.name}</h2>
      <p className="check-context" id="check-context">
        {note ??
          (item.countedAt ? `Last counted ${formatDate(item.countedAt)}` : "Not counted yet")}
      </p>
      <div className="check-count">
        <button
          className="quantity-button"
          type="button"
          aria-label={`One fewer ${item.unit}`}
          disabled={(count ?? item.quantity) <= 0}
          onClick={() => step(-1)}
        >
          <Minus size={26} strokeWidth={2} aria-hidden="true" />
        </button>
        <label>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            aria-label={`${item.name} on hand`}
            value={draft}
            onChange={(event) => setDraft(event.target.value.trim())}
            onFocus={(event) => event.target.select()}
          />
          <span>{item.unit}</span>
        </label>
        <button
          className="quantity-button"
          type="button"
          aria-label={`One more ${item.unit}`}
          onClick={() => step(1)}
        >
          <Plus size={26} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
      <button
        className="primary-button check-confirm"
        type="submit"
        ref={confirmRef}
        data-first-field
        aria-describedby="check-item check-context"
        aria-disabled={!armed || count === null}
      >
        {count === null ? (
          "Enter a whole number"
        ) : count === item.quantity ? (
          <>
            Count is right
            <span className="sr-only">{`${formatNumber(count)} ${item.unit}`}</span>
          </>
        ) : (
          <>
            Save {formatNumber(count)}
            <span className="sr-only">{item.unit}</span>
          </>
        )}
      </button>
      <button className="check-skip" type="button" onClick={onSkip}>
        {counted ? "Keep the saved count" : "Skip for now"}
      </button>
    </form>
  );
}

export function PantryCheck({
  items,
  queueCount,
  onSave,
  onFinish,
  onClose,
  onAddItem,
  onShowQueue,
}: PantryCheckProps): ReactNode {
  const dialogRef = useModal();
  const [deck, dispatch] = useReducer(deckReducer, items, deckOf);
  const [card] = deck.cards;
  const { checked, corrected, skipped, saving } = summarizeDeck(deck);
  const total = deck.cards.length + deck.answers.length;
  const finished = !card && saving === 0;

  async function answer(item: InventoryItem, quantity: number): Promise<void> {
    dispatch({ type: "answer", quantity });
    const outcome = await onSave(item, quantity);

    dispatch(
      outcome.saved
        ? { type: "saved", item: outcome.item }
        : { type: "returned", item: outcome.item, note: outcome.note },
    );
  }

  const finish = useEffectEvent(() => onFinish());

  useEffect(() => {
    if (finished) {
      finish();
    }
  }, [finished]);

  return (
    <dialog
      className="check-layer"
      ref={dialogRef}
      aria-label="Pantry check"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="check-header">
        <button
          className="icon-button"
          type="button"
          aria-label="Back to the previous item"
          disabled={!canGoBack(deck)}
          onClick={() => dispatch({ type: "back" })}
        >
          <Undo2 size={20} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <p role="status">
          {card ? `${formatNumber(deck.answers.length + 1)} of ${formatNumber(total)}` : ""}
        </p>
        <button
          className="icon-button"
          type="button"
          aria-label="Close pantry check"
          onClick={onClose}
        >
          <X size={21} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </header>
      <Jars deck={deck} />
      {card ? (
        <CheckCard
          key={card.item.id}
          card={card}
          onAnswer={(quantity) => runAction(answer(card.item, quantity))}
          onSkip={() => dispatch({ type: "skip" })}
        />
      ) : finished ? (
        <div className="check-card check-done">
          <p className="eyebrow">{skipped ? "Partly checked" : "Shelves match the ledger"}</p>
          <h2 ref={focusOnMount} tabIndex={-1}>
            {checked ? `${plural(checked, "item")} checked` : "Nothing checked yet"}
          </h2>
          <p className="check-context">
            {corrected ? `${plural(corrected, "count")} corrected.` : ""}
            {checked && !corrected ? "Every count was right." : ""}
            {skipped ? ` ${plural(skipped, "item")} skipped for later.` : ""}
          </p>
          <button className="primary-button check-confirm" type="button" onClick={onShowQueue}>
            {queueCount ? `See ${plural(queueCount, "item")} to buy` : "Nothing to buy"}
          </button>
          <button className="check-skip" type="button" onClick={onAddItem}>
            Found something that isn&apos;t listed? Add it
          </button>
        </div>
      ) : (
        <div className="check-card check-done">
          <Spinner label="Saving your last counts" />
        </div>
      )}
    </dialog>
  );
}
