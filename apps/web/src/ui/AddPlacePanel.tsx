import { useState } from "react";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { withNote, withSaved } from "../place/saved.ts";
import { useSaved } from "../place/savedStore.ts";
import type { Place } from "../search/photon.ts";
import { type AddPlace, useAppState, useDispatch } from "../state.tsx";
import { HoursPicker, noteHours } from "./HoursPicker.tsx";
import { Icon } from "./Icon.tsx";
import {
  type KindGroup,
  kindName,
  MISSING_KINDS,
  MISSING_MAX,
  missingPlaceNoteText,
  missingPlaceProblem,
} from "./missingPlace.ts";
import type { Block } from "./pickedHours.ts";
import { NOTE_LIMIT } from "./reportNote.ts";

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
  const [name, setName] = useState(addPlace?.name ?? "");
  const [kindId, setKindId] = useState("");
  const [hours, setHours] = useState("");
  const [blocks, setBlocks] = useState<Block[]>();
  const [website, setWebsite] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const sending = !!addPlace.sending;

  const kind = MISSING_KINDS.find((k) => k.id === kindId);
  const picked = noteHours(blocks);
  const place = {
    ...{ name, hours, website, phone, note },
    ...(kind ? { kind } : {}),
    ...(picked.hours ? { picked: picked.hours } : {}),
  };
  const problem = missingPlaceProblem(place);
  const text =
    kind &&
    missingPlaceNoteText(
      { ...place, kind },
      {
        title: t("addPlaceNoteTitle"),
        kind: t("addPlaceKind"),
        hours: t("openingHours"),
        unknown: t("hoursUnknown"),
        tags: t("addPlaceNoteTags"),
      },
    );
  const tooLong = !!text && text.length > NOTE_LIMIT;
  const ready = !problem && !picked.problem && !tooLong && addPlace.placed && !sending;
  const close = () => dispatch({ type: "closeAddPlace" });
  const [lon, lat] = addPlace.lngLat;

  const send = async () => {
    if (!kind || !ready) return;
    const { form } = addPlace;
    setError(undefined);
    dispatch({ type: "addPlaceSending", form, sending: true });
    try {
      const res = await fetch("/api/places/v1/notes", {
        method: "POST",
        signal: withTimeout(),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat, lon, text }),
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
      setError(res.status === 429 ? t("reportTooMany") : t("reportFailed"));
    } catch {
      setError(t("reportFailed"));
    }
    dispatch({ type: "addPlaceSending", form, sending: false });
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
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="report-text">
          {t("addPlaceKind")}
          <select value={kindId} required onChange={(e) => setKindId(e.target.value)}>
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
            onChange={(e) => setHours(e.target.value)}
          />
        </label>
        <HoursPicker blocks={blocks} onChange={setBlocks} />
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
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
        <label className="report-text">
          <Optional label={t("phone")} />
          <input
            type="tel"
            dir="ltr"
            value={phone}
            maxLength={MISSING_MAX.phone}
            onChange={(e) => setPhone(e.target.value)}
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
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <p className="dialog-note">{t("addPlaceHint")}</p>
        {problem === "website" || problem === "phone" ? (
          <p className="muted small" aria-live="polite">
            {problem === "website" ? t("addPlaceBadWebsite") : t("addPlaceBadPhone")}
          </p>
        ) : null}
        {tooLong ? (
          <p className="muted small" aria-live="polite">
            {t("noteTooLong")}
          </p>
        ) : null}
        {error ? <p className="status error">{error}</p> : null}
        <div className="report-actions">
          {/* (while sending: the answer says whether the note went out; leaving by back is
              still possible, the note goes out anyway) */}
          <button type="button" className="link-button" disabled={sending} onClick={close}>
            {t("cancel")}
          </button>
          <button type="submit" className="action primary" disabled={!ready}>
            {sending ? t("reportSending") : t("reportSend")}
          </button>
        </div>
      </form>
    </section>
  );
}
