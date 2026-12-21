import { useLayoutEffect, useRef } from "react";
import { t } from "../lib/i18n.ts";
import type { TripImport } from "../lib/sharedDirections.ts";
import { PlaceInput } from "../search/PlaceInput.tsx";
import { useDispatch } from "../state.tsx";

/** Reuse the normal search for each name. The current trip stays intact until the last pick. */
export function DirectionsImport({ trip }: { trip: TripImport }) {
  const ref = useRef<HTMLDialogElement>(null);
  const dispatch = useDispatch();
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  const stops = trip === "unsupported" ? [] : trip.stops;
  const index = stops.findIndex((s) => !s || typeof s === "string");
  const stop = stops[index];
  const role = index === 0 ? t("from") : index === stops.length - 1 ? t("to") : t("via");
  return (
    <dialog
      ref={ref}
      className="qr-dialog directions-import"
      aria-labelledby="import-title"
      onClose={() => dispatch({ type: "importDirections" })}
    >
      <h2 id="import-title" aria-live="polite">
        {trip === "unsupported"
          ? t("unsupportedLink")
          : t("chooseSharedStop", { n: index + 1, total: stops.length })}
      </h2>
      {trip !== "unsupported" ? (
        <PlaceInput
          key={`${index}:${stop}`}
          value={null}
          choiceKey={index}
          ariaLabel={role}
          // The field empties when it loses focus: the shared name still says which stop this is.
          placeholder={typeof stop === "string" ? stop : role}
          initialQuery={typeof stop === "string" ? stop : undefined}
          allowMyLocation={index === 0}
          onChange={(place) => {
            if (!place) return;
            const chosen = [...stops];
            chosen[index] = place;
            dispatch({ type: "importDirections", trip: { ...trip, stops: chosen } });
          }}
        />
      ) : null}
      <button type="button" className="action" onClick={() => ref.current?.close()}>
        {trip === "unsupported" ? t("close") : t("cancel")}
      </button>
    </dialog>
  );
}
