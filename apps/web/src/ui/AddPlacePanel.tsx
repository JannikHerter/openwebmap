import { useEffectEvent, useLayoutEffect, useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { withNote, withSaved } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import type { Place } from "../search/photon.ts";
import { type AddPlace, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "./Icon.tsx";
import {
  type KindGroup,
  kindName,
  MISSING_KINDS,
  MISSING_MAX,
  missingPlaceNoteText,
  missingPlaceProblem,
} from "./missingPlace.ts";

const GROUPS: Array<{ id: KindGroup; label: () => string }> = [
  { id: "shop", label: () => t("addPlaceShops") },
  { id: "health", label: () => t("addPlaceHealth") },
  { id: "food", label: () => t("addPlaceFood") },
  { id: "other", label: () => t("addPlaceOther") },
];

/** A field's label with "(optional)" after it, on one line (the label is a column). */
function Optional({ label }: { label: string }) {
  return (
    <span>
      {label} <span className="muted small">{t("optional")}</span>
    </span>
  );
}

/**
 * "Add a missing place": a shop, practice or café the map doesn't have becomes an anonymous
 * OpenStreetMap note at the pin, with the tags a mapper would set (missingPlace.ts), sent
 * through our places service like "Report a problem" (ADR 0006). A panel, not a dialog: the
 * map stays usable, a tap on it (or dragging the pin) moves the pin (MapInteractions, Markers).
 */
export function AddPlacePanel() {
  const { addPlace } = useAppState();
  // a form opened again starts empty
  return addPlace ? <AddPlaceForm key={addPlace.form} addPlace={addPlace} /> : null;
}

function AddPlaceForm({ addPlace }: { addPlace: AddPlace }) {
  const dispatch = useDispatch();
  const [saved, setSaved] = useSaved();
  const [draft, setDraft] = useState(addPlace.draft);
  const { name, kindId, hours, website, phone, note } = draft;
  const { form, error } = addPlace;
  // Keep typing local. When the panel goes away, save its last edit for Back/Forward.
  const saveDraft = useEffectEvent(() => {
    if (!addPlace.sent && draft !== addPlace.draft)
      dispatch({ type: "addPlaceDraft", form, draft });
  });
  useLayoutEffect(() => () => saveDraft(), []);
  const sending = !!addPlace.sending;

  const kind = MISSING_KINDS.find((k) => k.id === kindId);
  const place = { name, hours, website, phone, note, ...(kind ? { kind } : {}) };
  const problem = missingPlaceProblem(place);
  const close = () => dispatch({ type: "closeAddPlace" });
  const [lon, lat] = addPlace.lngLat;

  const send = async () => {
    if (!kind || problem || !addPlace.placed || sending) return;
    dispatch({ type: "addPlaceSending", form });
    try {
      const res = await fetch("/api/places/v1/notes", {
        method: "POST",
        signal: withTimeout(),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          lat,
          lon,
          text: missingPlaceNoteText(
            { ...place, kind },
            {
              title: t("addPlaceNoteTitle"),
              kind: t("addPlaceKind"),
              hours: t("openingHours"),
              tags: t("addPlaceNoteTags"),
            },
          ),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string };
      if (res.ok && data.url) {
        // the pin stays where the note is from now on
        dispatch({
          type: "addPlaceSent",
          form,
          sent: {
            url: data.url,
            name: name.replace(/\s+/g, " ").trim(),
            ...(kind.tags[0] ? { category: kind.tags[0].join("=") } : {}),
          },
        });
        return;
      }
      dispatch({
        type: "addPlaceFailed",
        form,
        error: res.status === 429 ? "reportTooMany" : "reportFailed",
      });
    } catch {
      dispatch({ type: "addPlaceFailed", form, error: "reportFailed" });
    }
  };

  const sent = addPlace.sent;
  if (sent) {
    const id = `pin:${lon.toFixed(6)},${lat.toFixed(6)}`;
    const savedNote = `${t("addPlaceSavedNote")} ${sent.url}`;
    const savedIt = saved.some((p) => p.id === id && p.note?.includes(sent.url));
    return (
      <section className="add-place">
        <h2>{t("addPlaceTitle")}</h2>
        <p role="status">{t("reportSent")}</p>
        <p>{t("addPlaceNext")}</p>
        <p>
          <a href={sent.url} target="_blank" rel="noopener noreferrer">
            {t("reportView")}
          </a>
        </p>
        <div className="report-actions">
          <button
            type="button"
            className="link-button"
            disabled={savedIt}
            onClick={() => {
              // a reminder on this device of what was reported, with the note's link (a pin
              // saved there before gets the link after its own note)
              const reported: Place = {
                id,
                name: sent.name,
                lngLat: addPlace.lngLat,
                ...(sent.category ? { category: sent.category } : {}),
              };
              setSaved((prev) => {
                const before = prev.find((p) => p.id === id)?.note;
                const next = withSaved(prev, reported);
                return next && withNote(next, id, before ? `${before}\n${savedNote}` : savedNote);
              });
            }}
          >
            <Icon name="star" filled={savedIt} size={16} />{" "}
            {savedIt ? t("saved") : t("addPlaceSave")}
          </button>
          <button type="button" className="action primary" onClick={close}>
            {t("close")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="add-place">
      <h2>{t("addPlaceTitle")}</h2>
      <p className={addPlace.placed ? "add-place-pin" : "add-place-pin unplaced"}>
        <Icon name="pin" size={18} />
        {addPlace.placed ? (
          <span>
            {t("addPlacePin")}{" "}
            <bdi dir="ltr" className="muted">
              {lat.toFixed(5)}, {lon.toFixed(5)}
            </bdi>
          </span>
        ) : (
          <span>{t("addPlacePinFirst")}</span>
        )}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        // the note is public: sent with its button only, not with Enter in a field (on a phone
        // the hint above the button may not have been on the screen yet)
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <label className="report-text">
          {t("addPlaceName")}
          <input
            type="text"
            value={name}
            required
            maxLength={MISSING_MAX.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label className="report-text">
          {t("addPlaceKind")}
          <select
            value={kindId}
            required
            onChange={(e) => setDraft({ ...draft, kindId: e.target.value })}
          >
            <option value="" disabled>
              {t("addPlaceChoose")}
            </option>
            {GROUPS.map((g) => (
              <optgroup key={g.id} label={g.label()}>
                {MISSING_KINDS.filter((k) => k.group === g.id).map((k) => (
                  <option key={k.id} value={k.id}>
                    {kindName(k)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="report-text">
          <Optional label={t("openingHours")} />
          <input
            type="text"
            value={hours}
            maxLength={MISSING_MAX.hours}
            placeholder={t("addPlaceHoursExample")}
            onChange={(e) => setDraft({ ...draft, hours: e.target.value })}
          />
        </label>
        <label className="report-text">
          <Optional label={t("website")} />
          <input
            type="text"
            inputMode="url"
            dir="ltr"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={website}
            maxLength={MISSING_MAX.website}
            placeholder="https://"
            onChange={(e) => setDraft({ ...draft, website: e.target.value })}
          />
        </label>
        <label className="report-text">
          <Optional label={t("phone")} />
          <input
            type="tel"
            dir="ltr"
            value={phone}
            maxLength={MISSING_MAX.phone}
            onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
          />
        </label>
        <label className="report-text">
          {kind && kind.tags.length === 0 ? (
            t("addPlaceWhatIsIt")
          ) : (
            <Optional label={t("addPlaceNote")} />
          )}
          <textarea
            value={note}
            rows={2}
            maxLength={MISSING_MAX.note}
            required={!!kind && kind.tags.length === 0}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          />
        </label>
        <p className="dialog-note">{t("addPlaceHint")}</p>
        {problem === "website" || problem === "phone" ? (
          <p className="muted small" aria-live="polite">
            {problem === "website" ? t("addPlaceBadWebsite") : t("addPlaceBadPhone")}
          </p>
        ) : null}
        {error ? <p className="status error">{t(error)}</p> : null}
        <div className="report-actions">
          {/* (while sending: the answer says whether the note went out; leaving by back is
              still possible, the note goes out anyway) */}
          <button type="button" className="link-button" disabled={sending} onClick={close}>
            {t("cancel")}
          </button>
          <button
            type="submit"
            className="action primary"
            disabled={sending || !!problem || !addPlace.placed}
          >
            {sending ? t("reportSending") : t("reportSend")}
          </button>
        </div>
      </form>
    </section>
  );
}
