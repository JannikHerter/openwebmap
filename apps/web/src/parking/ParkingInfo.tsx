import type { ParkingSite } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { t, tn } from "../lib/i18n.ts";
import { cardFeed } from "../place/nearbyFeed.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { assignSites, fetchParking, freeLabel, parkingCredit } from "./parking.ts";
import { UsualOccupancy } from "./UsualOccupancy.tsx";

export function isCarPark(place: Place): boolean {
  return (
    place.category === "amenity=parking" ||
    place.id.startsWith("rdw:") ||
    place.id.startsWith("gent:") ||
    place.id.startsWith("vdl:") ||
    place.id.startsWith("city:") ||
    place.id.startsWith("mobidata-bw:")
  );
}

/** Free spaces right now for a car park with live counts, refreshed every 2 minutes. */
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
  if (!site || !label) return null;
  return (
    <section className="charging-info parking-info" aria-label={t("parkingLive")}>
      <h3>
        <Icon name="parking" size={16} /> {t("parkingLive")}
      </h3>
      <p className={label.free > 0 ? "free" : "busy"}>
        {label.free > 0
          ? label.total
            ? tn("parkingFreeOf", label.free, { total: label.total })
            : tn("parkingFree", label.free)
          : t("parkingFull")}
        {site.standardSpacesFor
          ? ` · ${t("parkingRiders", { network: site.standardSpacesFor })}`
          : ""}
        {site.open === false ? ` · ${t("closedNow")}` : ""}
      </p>
      <p className="muted small">
        <LicensedText
          text={[
            site.updated ? t("chargingReported", { ago: formatAgo(site.updated) }) : undefined,
            // the publisher the licence asks to name, then the platform it came through
            `${t("chargingSource")}: ${parkingCredit(site)}`,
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
      <UsualOccupancy site={site} />
    </section>
  );
}
