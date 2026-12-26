import type { ParkingSite } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo, formatMetres } from "../lib/format.ts";
import { t, tn } from "../lib/i18n.ts";
import { cardFeed } from "../place/nearbyFeed.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { assignSites, fetchParking, freeLabel, maxHeight, PARKING_SOURCES } from "./parking.ts";
import { UsualOccupancy } from "./UsualOccupancy.tsx";

export function isCarPark(place: Place): boolean {
  return (
    place.category === "amenity=parking" ||
    place.id.startsWith("rdw:") ||
    place.id.startsWith("gent:") ||
    place.id.startsWith("mobidata-bw:")
  );
}

/**
 * Free spaces right now for a car park with live counts, refreshed every 2 minutes, and how high a
 * vehicle may be, also where nobody counts.
 */
export function ParkingInfo({ place }: { place: Place }) {
  const [site, setSite] = useState<ParkingSite>();
  useEffect(() => {
    setSite(undefined);
    const controller = new AbortController();
    const load = () =>
      cardFeed(place.lngLat, fetchParking, 200, controller.signal)
        // with its name: "P2" takes P2's count, not the closer P3's
        .then((res) => setSite(assignSites([place], res.sites).get(place.id)))
        .catch(() => {});
    void load();
    const timer = setInterval(() => !document.hidden && load(), 120_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [place]);

  const label = site ? freeLabel(site) : undefined;
  const height = maxHeight(place.name, place.tags?.maxheight, site);
  if (!label && !height) return null;
  return (
    <section
      className={`charging-info${label ? " parking-info" : ""}`}
      aria-label={t(label ? "parkingLive" : "parking")}
    >
      {site && label ? (
        <>
          <h3>
            <Icon name="parking" size={16} /> {t("parkingLive")}
          </h3>
          <p className={label.free > 0 ? "free" : "busy"}>
            {label.free > 0
              ? label.total
                ? tn("parkingFreeOf", label.free, { total: label.total })
                : tn("parkingFree", label.free)
              : t("parkingFull")}
            {site.open === false ? ` · ${t("closedNow")}` : ""}
          </p>
        </>
      ) : null}
      {height ? (
        <p className="charging-price">
          {t("maxHeight", { h: formatMetres(height.m) })}
          <span className="muted"> · {height.by}</span>
        </p>
      ) : null}
      {site && (label || height?.by !== "OpenStreetMap") ? (
        <p className="muted small">
          <LicensedText
            text={[
              label && site.updated
                ? t("chargingReported", { ago: formatAgo(site.updated) })
                : undefined,
              // the publisher the licence asks to name, then the platform it came through
              `${t("chargingSource")}: ${site.publisher ? `${site.publisher}, ` : ""}${PARKING_SOURCES[site.source]}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          {site.url ? (
            <>
              {" · "}
              <a href={site.url} target="_blank" rel="noopener noreferrer">
                {t("operatorPage")}
              </a>
            </>
          ) : null}
        </p>
      ) : null}
      {site && label ? <UsualOccupancy site={site} /> : null}
    </section>
  );
}
