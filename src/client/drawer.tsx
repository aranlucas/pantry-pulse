import { X } from "lucide-react";
import type { ReactNode } from "react";

import { useModal } from "./use-modal";

type DrawerProps = {
  id: string;
  eyebrow: string;
  title: string;
  intro: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
};

export function Drawer({
  id,
  eyebrow,
  title,
  intro,
  busy,
  onClose,
  children,
}: DrawerProps): ReactNode {
  const dialogRef = useModal();

  return (
    <dialog
      className="drawer-layer"
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();

        if (!busy) {
          onClose();
        }
      }}
      onClose={(event) => {
        // Browsers let a repeated Escape close a dialog even when its cancel was prevented.
        if (event.currentTarget.open) {
          return;
        }

        if (busy) {
          event.currentTarget.showModal();
        } else {
          onClose();
        }
      }}
    >
      <button
        className="drawer-backdrop"
        type="button"
        aria-label={`Close ${id} drawer`}
        onClick={onClose}
        disabled={busy}
      />
      <div className="link-drawer">
        <div className="drawer-header">
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h2 id={`${id}-title`}>{title}</h2>
          </div>
          <button
            className="icon-button drawer-close"
            type="button"
            aria-label={`Close ${id} drawer`}
            onClick={onClose}
            disabled={busy}
          >
            <X size={21} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
        <p className="drawer-intro">{intro}</p>
        {children}
      </div>
    </dialog>
  );
}
