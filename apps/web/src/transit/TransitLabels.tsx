import { Fragment } from "react";
import { isElsewhere } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { firstTransit, type TransitItinerary, type TransitLeg, type VehicleKind } from "./motis.ts";
import type { Clock } from "./time.ts";

/** "Pl. 4" for trains and metros, "Stop 3" for bus and tram bays (a bare "3" reads as a count). */
export function trackLabel(track: string, vehicle: VehicleKind | undefined): string {
  return t(vehicle === "train" || vehicle === "subway" ? "platform" : "stopPosition", { track });
}

/** Says so under times that aren't the device's (a timetable has each stop's own). */
export function LocalTimesNote({ times }: { times: Clock[] }) {
  return times.some(([at, zone]) => isElsewhere(at, zone)) ? (
    <p className="muted small">{t("localTimes")}</p>
  ) : null;
}

export function rentalIcon(leg: TransitLeg) {
  const type = leg.rental?.formFactor;
  if (type === "CAR") return "car";
  return type?.startsWith("SCOOTER") || type === "MOPED" ? "scooter" : "bike";
}

export function LineChip({
  leg,
}: {
  leg: Pick<TransitLeg, "vehicle" | "line" | "color" | "textColor">;
}) {
  const label = leg.line ?? "";
  return (
    <span
      className="line-chip"
      style={{ background: leg.color, color: leg.textColor, borderColor: leg.color }}
    >
      <Icon name={leg.vehicle ?? "train"} size={14} />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

/** Compact leg summary for the list: 🚶 4 › RE 1 › S 6 › 🚶 7. */
export function LegChips({ itinerary }: { itinerary: TransitItinerary }) {
  const directRental = !firstTransit(itinerary) && itinerary.legs.some((l) => l.rental);
  const onFoot = itinerary.legs.length === 1;
  // short walks left out; a train that changes its number on the way (interlined, "S 41 ›
  // S 41") shown once: it is one ride for the passenger
  const legs = itinerary.legs
    .filter((l) => directRental || onFoot || l.kind !== "walk" || l.durationS >= 120)
    .filter(
      (l, i, all) =>
        !(
          l.kind === "transit" &&
          all[i - 1]?.kind === "transit" &&
          all[i - 1]?.line === l.line &&
          all[i - 1]?.end === l.start
        ),
    );
  // read out as words ("walk 4 min, line RE 1, line S 6"), not as the chips' bare numbers
  const spoken = legs
    .map((l) => {
      const min = Math.round(l.durationS / 60);
      if (l.kind === "transit") return l.line ? t("legLine", { line: l.line }) : "";
      return t(
        l.kind === "rental" ? "legRentalMin" : l.kind === "car" ? "legCarMin" : "legWalkMin",
        { min },
      );
    })
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <span className="visually-hidden">{spoken}</span>
      <span className="leg-chips" aria-hidden>
        {legs.map((l, i) => (
          <Fragment key={`${l.start}-${l.kind}-${l.line ?? ""}`}>
            {i > 0 ? (
              <span className="leg-sep" aria-hidden>
                ›
              </span>
            ) : null}
            {l.kind === "transit" ? (
              <LineChip leg={l} />
            ) : (
              <span
                className={`walk-chip${l.kind === "rental" ? " rental-chip" : ""}`}
                title={
                  l.kind === "rental"
                    ? (l.rental?.system ?? "")
                    : l.kind === "car"
                      ? t("car")
                      : t("walk")
                }
              >
                <Icon
                  name={l.kind === "rental" ? rentalIcon(l) : l.kind === "car" ? "car" : "walk"}
                  size={14}
                />
                <span>{Math.round(l.durationS / 60)}</span>
              </span>
            )}
          </Fragment>
        ))}
      </span>
    </>
  );
}
