import type { ChargeLocation, PlugType } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { cardFeed } from "../place/nearbyFeed.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { fetchCharging, formatChargePrice, locationFor } from "./charging.ts";

const PLUGS: Record<PlugType, MessageKey> = {
  type2: "plugType2",
  ccs: "plugCcs",
  chademo: "plugChademo",
  type1: "plugType1",
  other: "plugOther",
};

const SOURCES: Record<ChargeLocation["source"], string> = {
  hamburg:
    "Bundesnetzagentur (CC BY 4.0), Freie und Hansestadt Hamburg, Behörde für Wirtschaft und Innovation, Elektro Ladestandorte Hamburg (dl-de/by-2-0), modified",
  belib:
    "Base nationale IRVE, transport.data.gouv.fr (Licence Ouverte 2.0), Ville de Paris / Total Marketing France, Belib’ (ODbL 1.0), modified",
  indigo: "INDIGO Group (ODbL 1.0), modified",
  letel: "LetEl / SoftControl A/S (CC BY 4.0), modified",
  greenmobility: "Route220 / STA Green Mobility / NOI Open Data Hub (CC0)",
  evolt:
    "Evolt Network, modified. Contains public sector information licensed under the Open Government Licence v3.0.",
  chargyuk:
    "char.gy, modified. Contains public sector information licensed under the Open Government Licence v3.0.",
  ndw: "NDW (DOT-NL)",
  chargy: "Chargy",
  ocpdb: "MobiData BW (OCPDB)",
  bnetza: "Bundesnetzagentur (CC BY 4.0)",
  bfe: 'Bundesamt für Energie BFE, "Ladestationen für Elektroautos" (Opendata BY ASK)',
  ecomovement: "Eco-Movement (CC BY 4.0)",
  irve: "Base nationale IRVE, transport.data.gouv.fr (Licence Ouverte 2.0)",
  fintraffic: "Fintraffic / digitraffic.fi (CC BY 4.0), modified",
  vialietuva: "Via Lietuva / ev.vialietuva.lt (CC BY 4.0), modified",
  tii: "Transport Infrastructure Ireland (CC BY 4.0), modified",
  yme: "Υπουργείο Υποδομών και Μεταφορών / data.gov.gr (CC BY 4.0), modified",
};

/** "Source: …" for the lists and the EV planner, each publisher once (the terms ask for it). */
export function chargingSourcesLine(sources: Iterable<ChargeLocation["source"]>): string {
  const shown = new Set(sources);
  if (shown.has("hamburg")) shown.delete("bnetza");
  if (shown.has("belib")) shown.delete("irve");
  return `${t("chargingSource")}: ${[...shown].map((s) => SOURCES[s] ?? s).join("; ")}`;
}

export function isChargingStation(place: Place): boolean {
  return place.category === "amenity=charging_station";
}

/** Live availability for a charging station (docs/data-sources/charging.md; BE without live state), refreshed every minute. */
export function ChargingInfo({ place }: { place: Place }) {
  const [loc, setLoc] = useState<ChargeLocation | undefined>();
  const [fetched, setFetched] = useState<string | undefined>();
  useEffect(() => {
    setLoc(undefined);
    const controller = new AbortController();
    const load = () =>
      cardFeed(place.lngLat, fetchCharging, 250, controller.signal)
        .then((res) => {
          const found = locationFor(res.locations, {
            id: place.id,
            lngLat: place.lngLat,
            name: place.name,
          });
          setLoc(found);
          setFetched(found ? res.fetched[found.source] : undefined);
        })
        .catch(() => {});
    void load();
    const timer = setInterval(() => !document.hidden && load(), 60_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [place.id, place.lngLat, place.name]);

  if (!loc) return null;
  // the German register has plugs and power, no live state
  const live = loc.connectors.some((c) => c.available !== undefined);
  // ad-hoc prices (AFIR): one line when all plugs cost the same, else per plug (also when
  // some plugs have none: one line would read as the price of all)
  const prices = [
    ...new Set(loc.connectors.flatMap((c) => (c.price ? [formatChargePrice(c.price)] : []))),
  ];
  const perPlug = prices.length > 1 || (prices.length > 0 && loc.connectors.some((c) => !c.price));
  return (
    <section className="charging-info" aria-label={live ? t("chargingLive") : t("chargingPoints")}>
      <h3>
        <Icon name="charging" size={16} /> {live ? t("chargingLive") : t("chargingPoints")}
      </h3>
      <ul>
        {loc.connectors.map((c) => (
          // two rows can share plug and power, with another tariff
          <li key={`${c.plug}-${c.powerKw}-${c.dc}-${JSON.stringify(c.price ?? null)}`}>
            <span className="plug">
              {/* 0 kW: the feed has no power for it (many Swiss charge points) */}
              {t(PLUGS[c.plug])}
              {c.powerKw > 0 ? (
                <>
                  {" · "}
                  <bdi>
                    {c.powerKw} kW{c.dc ? " DC" : ""}
                  </bdi>
                </>
              ) : c.dc ? (
                " DC"
              ) : null}
              {perPlug && c.price ? ` · ${formatChargePrice(c.price)}` : ""}
            </span>
            {c.available === undefined ? (
              <span className="muted">{c.total} ×</span>
            ) : (
              <span className={c.available > 0 ? "free" : "busy"}>
                {c.available > 0
                  ? t("chargingFree", { n: c.available, total: c.total })
                  : t("chargingBusy", { total: c.total })}
              </span>
            )}
          </li>
        ))}
      </ul>
      {prices.length ? (
        <p className="charging-price">
          {t("chargingAdHoc")}
          {perPlug ? "" : `: ${prices[0]}`}
        </p>
      ) : null}
      <p className="muted small">
        <LicensedText
          text={[
            loc.operator,
            loc.updated ? t("chargingReported", { ago: formatAgo(loc.updated) }) : undefined,
            `${t("chargingSource")}: ${loc.publisher ? `${loc.publisher}, ` : ""}${SOURCES[loc.source]}`,
            fetched ? t("chargingChecked", { ago: formatAgo(fetched) }) : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
      </p>
    </section>
  );
}
