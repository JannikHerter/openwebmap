import type { FuelMaxPrices, FuelPrices, FuelSource, FuelStation } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import { formatAgo } from "../lib/format.ts";
import { locale, t } from "../lib/i18n.ts";
import { loadCountryAt } from "../lib/region.ts";
import { cardFeed } from "../place/nearbyFeed.ts";
import { countryName, type Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { FuelComplaintDialog } from "./FuelComplaintDialog.tsx";
import {
  assignStations,
  FUEL_KINDS,
  fetchFuel,
  formatFuelPrice,
  fuelLabel,
  isFeedStation,
  maxPricesAt,
  reportedAt,
} from "./fuel.ts";

/** Who publishes the maximum prices, named as their licences ask. */
export const MAX_SOURCES: Record<FuelMaxPrices["source"], { name: string; url: string }> = {
  statbel: {
    name: "FPS Economy / Statbel (CC BY 4.0)",
    url: "https://economie.fgov.be/en/themes/energy/energy-prices/maximum-prices-petroleum/official-rate-petroleum",
  },
  statec: {
    name: "STATEC (CC0)",
    url: "https://lustat.statec.lu/vis?df[ds]=ds-release&df[id]=DSD_PRIX_ESSENCE@DF_E5301&df[ag]=LU1",
  },
};

/** The name § 7 MTSKraftV asks us to mark the German stations' prices with. */
export const MTSK_SOURCE = "Markttransparenzstelle für Kraftstoffe (MTS-K)";

const dayFmt = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });

/** "2026-12-05" → "5 Dec" / "5. Dez." */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return dayFmt.format(new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1));
}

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
              <span className="muted small"> {reportedAt(station, kind)}</span>
            ) : null}
          </span>
          <strong>{formatFuelPrice(prices[kind] as number)}</strong>
        </li>
      ))}
    </ul>
  );
}

/**
 * A fuel station's prices (ES, FR, IT, PT; DE: MTS-K, once approved) or, in Belgium and
 * Luxembourg, the official maximum prices. Refreshed every 2 minutes while the card is open.
 */
export function FuelInfo({ place }: { place: Place }) {
  const [{ station, source }, setStation] = useState<{
    station?: FuelStation;
    /** Its publisher; none for MTS-K's. */
    source?: FuelSource;
  }>({});
  const [max, setMax] = useState<FuelMaxPrices>();
  const [reporting, setReporting] = useState(false);
  useEffect(() => {
    setStation({});
    setMax(undefined);
    const controller = new AbortController();
    const load = () =>
      cardFeed(place.lngLat, fetchFuel, 200, controller.signal)
        .then(async (res) => {
          const found = isFeedStation(place.id)
            ? res.stations.find((s) => s.id === place.id)
            : assignStations([place], res.stations).get(place.id);
          setStation(found ? { station: found, source: res.sources?.[found.source] } : {});
          // the search index's country comes first: most stations of a fuel-tourism strip stand
          // right at a border (Martelange, Rodange)
          const country =
            place.country ?? (res.max.length && (await loadCountryAt())?.(place.lngLat));
          if (!controller.signal.aborted)
            setMax(country ? maxPricesAt({ country }, res.max) : undefined);
        })
        .catch(() => {});
    void load();
    const timer = setInterval(() => !document.hidden && load(), 120_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [place]);

  if (station && Object.keys(station.prices).length) {
    return (
      <section className="charging-info fuel-info" aria-label={t("fuelPrices")}>
        <h3>
          <Icon name="fuel" size={16} /> {t("fuelPrices")}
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
