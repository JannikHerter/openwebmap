import { useEffect, useRef } from "react";
import { t } from "../lib/i18n.ts";
import { lazyNamed } from "../lib/lazy.ts";
import { ErrorBoundary } from "./ErrorBoundary.tsx";

const ShortcutTable = lazyNamed(() => import("./ShortcutTable.tsx"), "ShortcutTable");
export const preloadShortcuts = ShortcutTable.preload;

/** "?" on the map: the keyboard shortcuts, which work while the map has focus (Tab to it). */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click is a mouse convenience; Escape closes a modal dialog natively
    <dialog
      ref={ref}
      className="shortcuts-dialog"
      aria-labelledby="shortcuts-title"
      onClose={onClose}
      onClick={(e) => {
        // click on the backdrop closes
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <h2 id="shortcuts-title">{t("keyboardShortcuts")}</h2>
      <p className="dialog-note">{t("shortcutsMapNote")}</p>
      <ErrorBoundary inline>
        <ShortcutTable />
      </ErrorBoundary>
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {t("close")}
      </button>
    </dialog>
  );
}
