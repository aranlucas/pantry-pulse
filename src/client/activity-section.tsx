import { ArrowDown, ArrowUp, ScanLine } from "lucide-react";
import type { ReactNode } from "react";

import { formatActivitySource, formatDate, formatRfidUid } from "./format";
import type { ActivityEvent } from "./types";

type ActivitySectionProps = {
  events: ActivityEvent[];
  disabled?: boolean;
  onUndo?: (event: ActivityEvent) => void;
};

export function ActivitySection({
  events,
  disabled = false,
  onUndo,
}: ActivitySectionProps): ReactNode {
  return (
    <section className="activity-section" aria-label="Recent scans" id="activity-view">
      <div className="activity-heading">
        <div>
          <p className="eyebrow">The paper trail</p>
          <h2>Recent scans</h2>
        </div>
        <ScanLine size={25} strokeWidth={1.6} aria-hidden="true" />
      </div>
      {events.length ? (
        <table className="activity-table" aria-label="Recent pantry scans">
          <thead>
            <tr className="activity-table-head">
              <th scope="col">Event</th>
              <th scope="col">Item</th>
              <th scope="col">Source</th>
              <th scope="col">When</th>
            </tr>
          </thead>
          <tbody>
            {events.map((event) => {
              const consumed = event.delta < 0;
              const happenedAt = event.occurredAt ?? event.createdAt;

              return (
                <tr className="activity-row" key={event.eventId}>
                  <td className={`activity-direction ${consumed ? "is-consumed" : "is-restocked"}`}>
                    {consumed ? (
                      <ArrowDown size={17} strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <ArrowUp size={17} strokeWidth={2} aria-hidden="true" />
                    )}
                    <span className="sr-only">{consumed ? "Consumed" : "Restocked"}</span>
                  </td>
                  <td className="activity-item">
                    <strong>{event.itemName}</strong>
                    <small>
                      {event.alreadyCounted
                        ? "Already in your count"
                        : formatRfidUid(event.rfidUid)}
                    </small>
                  </td>
                  <td className="activity-source">
                    {formatActivitySource(event.source)}
                    {event.undoable && onUndo ? (
                      <button
                        className="activity-undo"
                        type="button"
                        disabled={disabled}
                        aria-label={`Undo ${consumed ? "use" : "restock"} of ${event.itemName}`}
                        onClick={() => onUndo(event)}
                      >
                        Undo
                      </button>
                    ) : null}
                  </td>
                  <td className="activity-time">
                    <time dateTime={happenedAt}>{formatDate(happenedAt)}</time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <div className="empty-state activity-empty">
          <ScanLine size={28} strokeWidth={1.6} aria-hidden="true" />
          <p>Scans will appear here as the station records them.</p>
        </div>
      )}
    </section>
  );
}
