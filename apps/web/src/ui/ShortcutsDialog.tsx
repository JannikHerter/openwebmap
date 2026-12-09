import { useEffect, useRef } from "react";
import { type MessageKey, t } from "../lib/i18n.ts";

/** Keys (each a <kbd>, "/" between alternatives) and what they do. */
const SHORTCUTS: ReadonlyArray<{ keys: MessageKey[]; does: MessageKey }> = [
  { keys: ["keyArrows"], does: "shortcutPan" },
  { keys: ["keyPlus", "keyMinus"], does: "shortcutZoom" },
  { keys: ["keyShiftLeftRight"], does: "shortcutRotate" },
  { keys: ["keyShiftUpDown"], does: "shortcutTilt" },
  { keys: ["keyDigits"], does: "shortcutOpenNumbered" },
  { keys: ["keyEnter"], does: "shortcutWhatsHere" },
  { keys: ["keyContextMenu", "keyShiftF10"], does: "shortcutMapMenu" },
  { keys: ["keyI"], does: "shortcutDescribe" },
  { keys: ["keySlash"], does: "shortcutSearch" },
  { keys: ["keyEscape"], does: "shortcutClose" },
  { keys: ["keyQuestion"], does: "shortcutHelp" },
];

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
      <table className="shortcuts">
        <tbody>
          {SHORTCUTS.map(({ keys, does }) => (
            <tr key={does}>
              <th scope="row">
                {keys.map((k, i) => (
                  <span key={k}>
                    {i > 0 ? " / " : null}
                    <kbd>{t(k)}</kbd>
                  </span>
                ))}
              </th>
              <td>{t(does)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {t("close")}
      </button>
    </dialog>
  );
}
