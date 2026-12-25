import { useEffect, useId, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { ShareListDialog } from "./SharedList.tsx";
import {
  listNames,
  MAX_LIST_NAME,
  MAX_NOTE,
  type PlaceLabel,
  withDetails,
  withLabel,
} from "./saved.ts";
import { useSaved } from "./savedStore.ts";

const LABELS: Array<{ id: PlaceLabel; icon: string; text: "labelHome" | "labelWork" }> = [
  { id: "home", icon: "home", text: "labelHome" },
  { id: "work", icon: "work", text: "labelWork" },
];

/**
 * Home / work, the list and a private note of a place on the place card. Home and work can be
 * set for any place (that saves it); list and note once it is saved.
 */
export function SavedDetails({ place }: { place: Place }) {
  const [saved, setSaved] = useSaved();
  const entry = saved.find((p) => p.id === place.id);
  const [note, setNote] = useState(entry?.note ?? "");
  const [list, setList] = useState(entry?.list ?? "");
  const listsId = useId();
  const [sharing, setSharing] = useState(false);
  // another tab, or the place card of another place
  useEffect(() => setNote(entry?.note ?? ""), [entry?.note]);
  useEffect(() => setList(entry?.list ?? ""), [entry?.list]);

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
      </div>
      {entry ? (
        <>
          <label className="saved-field">
            <span>{t("placeList")}</span>
            <input
              type="text"
              list={listsId}
              value={list}
              maxLength={MAX_LIST_NAME}
              placeholder={t("placeListNone")}
              onChange={(e) => setList(e.target.value)}
              onBlur={() => setSaved((prev) => withDetails(prev, place.id, { list }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
            <datalist id={listsId}>
              {listNames(saved).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          {/* (on phones the home screen doesn't show the lists: shared from here) */}
          {!saved.some((p) => p.list === entry.list && !p.label) ? null : (
            <button type="button" className="link-button" onClick={() => setSharing(true)}>
              <Icon name="share" size={14} /> {t("shareList")}
            </button>
          )}
          {sharing ? (
            <ShareListDialog
              {...(entry.list ? { name: entry.list } : {})}
              places={saved.filter((p) => p.list === entry.list)}
              onClose={() => setSharing(false)}
            />
          ) : null}
          <label className="saved-field">
            <span>{t("placeNote")}</span>
            <textarea
              value={note}
              rows={2}
              maxLength={MAX_NOTE}
              placeholder={t("placeNoteHint")}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => setSaved((prev) => withDetails(prev, place.id, { note }))}
            />
          </label>
        </>
      ) : null}
    </section>
  );
}
