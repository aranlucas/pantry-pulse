import { useEffect, useRef } from "react";

/** Opens a dialog modally while mounted and stops the page behind it from scrolling. */
export function useModal() {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>("[data-first-field]")?.focus();
    document.body.classList.add("drawer-open");

    return () => {
      dialog?.close();
      document.body.classList.remove("drawer-open");
    };
  }, []);

  return dialogRef;
}
