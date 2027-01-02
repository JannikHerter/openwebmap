import { useEffect, useId, useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { listNamed, listNames, listsOf, MAX_LIST_NAME, withOnList } from "./lists.ts";
import {
  MAX_NOTE,
  MAX_OWN_LABEL,
  type PlaceLabel,
  type SavedPlace,
  withLabel,
  withNote,
  withOwnLabel,
} from "./saved.ts";
import { tidyHidden, useSaved } from "./savedStore.ts";
import "./savedDetails.css";

const LABELS: Array<{ id: PlaceLabel; icon: string; text: "labelHome" | "labelWork" }> = [
  { id: "home", icon: "home", text: "labelHome" },
  { id: "work", icon: "work", text: "labelWork" },
];

/** A chip that becomes a field when pressed: for a new list or the user's own label. */
function NameChip({
  text,
  active = false,
  value = "",
  label,
  placeholder,
  maxLength,
  suggestions = [],
  onSave,
}: {
  text: string;
  active?: boolean;
  value?: string;
  label: string;
  placeholder: string;
  maxLength: number;
  suggestions?: string[];
  onSave: (text: string) => void;
}) {
  const [typed, setTyped] = useState<string>();
  /** Closed with a key: the focus goes back to the chip. */
  const byKey = useRef(false);
  const listId = useId();
  const close = (save: boolean) => {
    // (once: a browser may send a blur for the field that is taken away)
    if (typed === undefined) return;
    setTyped(undefined);
    if (save && typed !== value) onSave(typed);
  };
  if (typed === undefined)
    return (
      <button
        type="button"
        className={`chip-button${active ? " active" : ""}`}
        // biome-ignore lint/a11y/noAutofocus: only after a key closed the field it was
        autoFocus={byKey.current}
        onClick={() => {
          byKey.current = false;
          setTyped(value);
        }}
      >
        {active ? text : null}
        <Icon name={active ? "edit" : "plus"} size={14} />
        {active ? null : text}
      </button>
    );
  return (
    <>
      <input
        type="text"
        className="name-chip"
        aria-label={label}
        placeholder={placeholder}
        maxLength={maxLength}
        value={typed}
        list={suggestions.length ? listId : undefined}
        // biome-ignore lint/a11y/noAutofocus: the chip was just pressed, to type a name
        autoFocus
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => close(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
          byKey.current = true;
          close(e.key === "Enter");
        }}
      />
      {suggestions.length ? (
        <datalist id={listId}>
          {suggestions.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

/** So many lists as chips on the card; the others are suggested while typing. */
const LIST_CHIPS = 12;

/**
 * Home, work or a label of the user's own, the lists and a private note of a place on the place
 * card. A label can be set for any place (that saves it); lists and note once it is saved.
 */
export function SavedDetails({ place, entry }: { place: Place; entry: SavedPlace | undefined }) {
  const [saved, setSaved] = useSaved();
  const [note, setNote] = useState(entry?.note ?? "");
  // another tab, or the place card of another place
  useEffect(() => setNote(entry?.note ?? ""), [entry?.note]);
  // a list whose last place is taken off it is gone, but not from under the finger
  const [before] = useState(() => listNames(saved));
  const names = [...new Set([...before, ...listNames(saved)])];
  const own = entry ? listsOf(entry) : [];
  const shown = [
    ...own,
    ...names
      .filter((n) => !own.includes(n))
      .slice(0, own.length < LIST_CHIPS ? LIST_CHIPS - own.length : 0),
  ];

  return (
    <section className="saved-details" aria-label={t("yourPlace")}>
      <div className="saved-labels">
        <span className="muted">{t("markAs")}</span>
        {LABELS.map((l) => (
          <button
            key={l.id}
            type="button"
            className={`chip-button${entry?.label === l.id ? " active" : ""}`}
            aria-pressed={entry?.label === l.id}
            onClick={() => setSaved((prev) => withLabel(prev, place, l.id))}
          >
            <Icon name={l.icon} size={16} /> {t(l.text)}
          </button>
        ))}
        <NameChip
          text={entry?.ownLabel ?? t("ownLabel")}
          active={!!entry?.ownLabel}
          value={entry?.ownLabel}
          label={t("ownLabel")}
          placeholder={t("ownLabelHint")}
          maxLength={MAX_OWN_LABEL}
          onSave={(text) => setSaved((prev) => withOwnLabel(prev, place, text))}
        />
      </div>
      {entry ? (
        <>
          <fieldset className="saved-labels" aria-label={t("placeLists")}>
            <span className="muted">{t("placeLists")}</span>
            {/* (in the order of the lists: a chip doesn't move when it is pressed) */}
            {names
              .filter((n) => shown.includes(n))
              .map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`chip-button${own.includes(name) ? " active" : ""}`}
                  aria-pressed={own.includes(name)}
                  onClick={() => {
                    const on = !own.includes(name);
                    if (setSaved((prev) => withOnList(prev, entry.id, name, on)) && !on)
                      tidyHidden();
                  }}
                >
                  {name}
                </button>
              ))}
            <NameChip
              text={t("newList")}
              label={t("newList")}
              placeholder={t("newListHint")}
              maxLength={MAX_LIST_NAME}
              suggestions={names.filter((n) => !shown.includes(n))}
              onSave={(text) =>
                setSaved((prev) => {
                  const name = listNamed(listNames(prev), text);
                  return name ? withOnList(prev, entry.id, name, true) : prev;
                })
              }
            />
          </fieldset>
          <label className="saved-field">
            <span>{t("placeNote")}</span>
            <textarea
              value={note}
              rows={2}
              maxLength={MAX_NOTE}
              placeholder={t("placeNoteHint")}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => setSaved((prev) => withNote(prev, entry.id, note))}
            />
          </label>
        </>
      ) : null}
    </section>
  );
}
