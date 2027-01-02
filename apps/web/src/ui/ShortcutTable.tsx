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

export function ShortcutTable() {
  return (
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
  );
}
