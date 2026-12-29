import { formatAgo } from "../lib/format.ts";
import { t, tn } from "../lib/i18n.ts";
import { useCardFeed } from "../place/nearbyFeed.ts";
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
  const feed = useCardFeed(place.lngLat, fetchParking, 200, 120_000);
  if (!feed) return null;
  // with its name: "P2" takes P2's count, not the closer P3's
  const site = assignSites([place], feed.answer.sites).get(place.id);
  const label = site ? freeLabel(site) : undefined;
  if (!site || !label) return null;
  const title = t(feed.stale ? "lastKnownAvailability" : "parkingLive");
  return (
    <section className="charging-info parking-info" aria-label={title}>
      <h3>
        <Icon name="parking" size={16} /> {title}
      </h3>
      <p className={feed.stale ? "muted" : label.free > 0 ? "free" : "busy"}>
        {label.free > 0
          ? label.total
            ? tn("parkingFreeOf", label.free, { total: label.total })
            : tn("parkingFree", label.free)
          : t("parkingFull")}
        {site.standardSpacesFor
          ? ` · ${t("parkingRiders", { network: site.standardSpacesFor })}`
          : ""}
        {!feed.stale && site.open === false ? ` · ${t("closedNow")}` : ""}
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
      <UsualOccupancy site={site} stale={feed.stale} />
    </section>
  );
}
