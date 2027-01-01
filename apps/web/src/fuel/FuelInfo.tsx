import type { FuelPrices, FuelSource, FuelStation } from "@openwebmap/shared";
import { useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useCountryAt } from "../lib/region.ts";
import { useCardFeed } from "../place/nearbyFeed.ts";
import { countryName, type Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { FuelComplaintDialog } from "./FuelComplaintDialog.tsx";
import {
  assignStations,
  FUEL_KINDS,
  fetchFuel,
  formatDay,
  formatFuelPrice,
  fuelLabel,
  isFeedStation,
  MAX_SOURCES,
  maxPricesAt,
  reportedAt,
} from "./fuel.ts";

/** The name § 7 MTSKraftV asks us to mark the German stations' prices with. */
export const MTSK_SOURCE = "Markttransparenzstelle für Kraftstoffe (MTS-K)";

/** `station` and `source`: an open feed's, each price with its time. */
function PriceRows({
  prices,
  station,
  source,
}: {
  prices: FuelPrices;
  station?: FuelStation;
  source?: FuelSource;
}) {
  return (
    <ul>
      {FUEL_KINDS.filter((k) => prices[k] !== undefined).map((kind) => (
        <li key={kind}>
          <span>
            {fuelLabel(kind, station, source)}
            {station && source ? (
              <span className="muted small"> {reportedAt(station, kind, source)}</span>
            ) : null}
          </span>
          <strong>{formatFuelPrice(prices[kind] as number, station?.currency)}</strong>
        </li>
      ))}
    </ul>
  );
}

/**
 * A fuel station's prices or, in Belgium and
 * Luxembourg, the official maximum prices. Refreshed every 2 minutes while the card is open.
 */
export function FuelInfo({ place }: { place: Place }) {
  const [reporting, setReporting] = useState(false);
  const feed = useCardFeed(place.lngLat, fetchFuel, 200, 120_000);
  const countryAt = useCountryAt(!place.country && !!feed?.answer.max.length);
  if (!feed) return null;
  const { stations, sources } = feed.answer;
  const station = isFeedStation(place.id)
    ? stations.find((s) => s.id === place.id)
    : assignStations([place], stations).get(place.id);
  if (station && Object.keys(station.prices).length) {
    const source = sources?.[station.source];
    const title = t(feed.stale ? "lastKnownPrices" : "fuelPrices");
    return (
      <section className="charging-info fuel-info" aria-label={title}>
        <h3>
          <Icon name="fuel" size={16} /> {title}
        </h3>
        {station.source === "example" ? <p className="fuel-example">{t("fuelExample")}</p> : null}
        <PriceRows prices={station.prices} station={station} source={source} />
        <p className="muted small">
          {[
            // the station's master data, as § 7 MTSKraftV asks: prices go with their station
            t("fuelReportedFor", {
              station: [station.name, station.address].filter(Boolean).join(", "),
            }),
            station.updated && !source
              ? t("chargingReported", { ago: formatAgo(station.updated) })
              : undefined,
            `${t("chargingSource")}: ${source ? "" : MTSK_SOURCE}`,
          ]
            .filter(Boolean)
            .join(" · ")}
          {source ? <LicensedText text={source.name} href={source.url} /> : null}
        </p>
        {source ? null : (
          <button type="button" className="link-button" onClick={() => setReporting(true)}>
            {t("fuelReport")}
          </button>
        )}
        {reporting ? (
          <FuelComplaintDialog station={station} onClose={() => setReporting(false)} />
        ) : null}
      </section>
    );
  }
  // The search index's country comes first: stations often stand right at a border.
  const country = place.country ?? countryAt?.(place.lngLat);
  const max = country && maxPricesAt({ country }, feed.answer.max);
  if (max) {
    const source = MAX_SOURCES[max.source];
    return (
      <section className="charging-info fuel-info" aria-label={t("fuelMaxPrices")}>
        <h3>
          <Icon name="fuel" size={16} /> {t("fuelMaxPrices")}
        </h3>
        <PriceRows prices={max.prices} />
        <p className="muted small">
          {t("fuelMaxNote", {
            country: countryName(max.country) ?? max.country.toUpperCase(),
            date: formatDay(max.validFrom),
          })}{" "}
          {t("chargingSource")}: <LicensedText text={source.name} href={source.url} />
        </p>
      </section>
    );
  }
  return null;
}
