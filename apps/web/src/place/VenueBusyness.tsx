import type { VenueOccupancy } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { loadCore } from "../engine/core.ts";
import { formatAgo } from "../lib/format.ts";
import { locale, t } from "../lib/i18n.ts";
import { OccupancyChart } from "../parking/UsualOccupancy.tsx";
import type { Place } from "../search/photon.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import { fetchOccupancy, occupancyForCard } from "./occupancy.ts";
import type { PlaceHours } from "./openingHours.ts";

/** How busy a place is now and usually, where its operator publishes counts. */
export function VenueBusyness({
  osm,
  hours,
}: {
  osm: NonNullable<Place["osm"]>;
  hours: PlaceHours | undefined;
}) {
  const [venue, setVenue] = useState<VenueOccupancy>();
  const { type, id } = osm;
  const hasHours = !!hours;
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      try {
        const found = await fetchOccupancy({ type, id }, controller.signal);
        // which of the counted hours are opening hours (without it all of them are shown)
        if (found && hasHours) await loadCore().catch(() => {});
        if (!controller.signal.aborted) setVenue(found);
      } catch {
        // Keep the chart on a failed refresh, but recheck the age of the live reading.
        if (!controller.signal.aborted) setVenue((last) => last && { ...last });
      }
    };
    void load();
    const timer = setInterval(load, 120_000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      controller.abort();
    };
  }, [type, id, hasHours]);

  const card = venue && occupancyForCard(venue, hours, Date.now());
  if (!card) return null;
  const { live, chart, liveCount } = card;
  return (
    <section className="charging-info" aria-label={t("venueBusyness")}>
      <h3>{t("venueBusyness")}</h3>
      {live ? (
        <>
          <strong>
            {[
              live.level && t("venueLevel", { level: live.level.value, of: live.level.of }),
              t("venueCount", { count: live.count.toLocaleString(locale) }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </strong>
          <p className="muted small">{t("chargingReported", { ago: formatAgo(live.updated) })}</p>
        </>
      ) : null}
      <p className="muted small">
        <LicensedText text={`${t("chargingSource")}: ${venue.source} · ${t("venueSensorNote")}`} />
      </p>
      {chart ? <OccupancyChart typical={chart} live={liveCount} timeZone={venue.timeZone} /> : null}
    </section>
  );
}
