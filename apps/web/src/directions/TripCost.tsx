import type { FuelSource } from "@openwebmap/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { fetchFuel, formatDay, fuelLabel, MAX_SOURCES, reportedAt } from "../fuel/fuel.ts";
import { locale, t } from "../lib/i18n.ts";
import { useStored } from "../lib/storage.ts";
import { countryName } from "../search/photon.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import type { Span } from "./evUse.ts";
import {
  boxAtStart,
  CURRENCIES,
  costOf,
  currencyFor,
  type Energy,
  formatCost,
  formatUnitPrice,
  isOld,
  MAX_PEOPLE,
  MAX_PRICE,
  type OpenPrice,
  openPrice,
  ownPrice,
  peopleOf,
  type TripPrices,
} from "./tripCost.ts";
import type { Route } from "./valhalla.ts";
import "./tripCost.css";

interface Trip {
  route: Route;
  energy: Energy;
  /** Litres or kWh, from the least to the most, and as the line says it: "17–23". */
  used: Span;
  amount: string;
}

/** A price and whose it is. */
type Around = OpenPrice & { label: string; source?: FuelSource };

/** The open price around the start: undefined while it is asked for, null where there is none. */
function usePriceAround(route: Route, energy: Energy, needed: boolean): Around | null | undefined {
  const [found, setFound] = useState<{ key: string; around: Around | null }>();
  const country = route.countries?.[0];
  const box = route.shape[0] && boxAtStart(route.shape[0]);
  const key = JSON.stringify([box, country, energy]);
  const ask = needed && energy !== "electric" && !!country;
  useEffect(() => {
    if (!ask) return;
    const [area, at, kind] = JSON.parse(key) as [Parameters<typeof fetchFuel>[0], string, Energy];
    const controller = new AbortController();
    fetchFuel(area, controller.signal)
      .then((res): Around | null => {
        const open = openPrice(res, kind, at);
        if (!open) return null;
        const source = open.station
          ? res.sources?.[open.station.source]
          : open.max && MAX_SOURCES[open.max.source];
        return { ...open, source, label: fuelLabel(open.kind, open.station, source) };
      })
      .catch(() => null)
      .then((around) => {
        if (!controller.signal.aborted) setFound({ key, around });
      });
    return () => controller.abort();
  }, [ask, key]);
  if (!ask) return null;
  return found?.key === key ? found.around : undefined;
}

/**
 * What the energy in the line before it costs, as a button that opens the details; without a
 * price a button to enter one.
 */
export function TripCost(trip: Trip) {
  const { route, used, energy } = trip;
  const [stored, setPrices] = useStored<TripPrices | null>("trip-prices", null);
  const prices = stored ?? {};
  const [open, setOpen] = useState(false);
  const own = ownPrice(prices, energy);
  const around = usePriceAround(route, energy, !own || open);
  const price = own ?? around;
  // (nothing yet: "enter a price" would turn into a cost a moment later)
  if (!price && around === undefined && !open) return null;
  const people = peopleOf(prices);
  const cost = (n?: number) => price && formatCost(costOf(used, price.price, n), price.currency);
  const each = people > 1 ? ` · ${t("tripCostEach", { cost: cost(people) ?? "" })}` : "";
  return (
    <>
      {" "}
      <button type="button" className="link-button trip-cost" onClick={() => setOpen(true)}>
        {price
          ? `${t("tripCost", { cost: cost() ?? "" })}${each}${
              own && isOld(own) ? ` · ${t("tripCostOld", { date: monthOf(own.at) })}` : ""
            }`
          : t("tripCostEnter")}
      </button>
      {open ? (
        <CostDialog
          {...trip}
          prices={prices}
          around={around}
          onSave={setPrices}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

const monthFmt = new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" });
const monthOf = (at: number) => monthFmt.format(at);
const dateFmt = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

function CostDialog({
  route,
  used,
  amount,
  energy,
  prices,
  around,
  onSave,
  onClose,
}: Trip & {
  prices: TripPrices;
  around: Around | null | undefined;
  onSave: (prices: TripPrices) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  const own = ownPrice(prices, energy);
  const [typed, setTyped] = useState(own ? String(own.price) : "");
  const [currency, setCurrency] = useState(() => currencyFor(prices, energy, route.countries?.[0]));
  const [people, setPeople] = useState(String(peopleOf(prices)));
  const entered = Number(typed);
  // what the fields say now, before it is saved
  const price =
    entered > 0 && entered <= MAX_PRICE
      ? { price: entered, currency }
      : typed === ""
        ? around
        : undefined;
  const heads = peopleOf({ people: Number(people) });
  const inUnit = (n: string) => t(energy === "electric" ? "energyKwh" : "energyLitres", { n });
  const unit = inUnit("").replace("≈", "").trim();

  const save = (e: FormEvent) => {
    e.preventDefault();
    const { [energy]: _, ...rest } = prices;
    onSave({
      ...rest,
      people: heads,
      // (saved again, the price is confirmed: its date is new too)
      ...(typed === "" ? {} : { [energy]: { price: entered, currency, at: Date.now() } }),
    });
    onClose();
  };

  return (
    <dialog ref={ref} className="report-dialog" aria-label={t("tripCostTitle")} onClose={onClose}>
      <h2>{t("tripCostTitle")}</h2>
      {price ? (
        <p>
          {inUnit(amount)} × {formatUnitPrice(price.price, price.currency)}/{unit} ≈{" "}
          <strong>{formatCost(costOf(used, price.price), price.currency)}</strong>
          {heads > 1
            ? ` · ${t("tripCostEach", { cost: formatCost(costOf(used, price.price, heads), price.currency) })}`
            : null}
        </p>
      ) : null}
      <p className="dialog-note">
        {t("tripCostWithout")} {energy === "electric" ? t("tripCostPower") : null}{" "}
        {route.crossesBorder ? t("tripCostBorder") : null}
      </p>
      {around ? (
        <p className="dialog-note">
          {around.label}, {formatUnitPrice(around.price, around.currency)}/{unit}
          {around.max ? ". " : ": "}
          {around.max
            ? t("fuelMaxNote", {
                country: countryName(around.max.country) ?? around.max.country.toUpperCase(),
                date: formatDay(around.max.validFrom),
              })
            : t(around.source?.snapshot ? "tripCostSnapshot" : "tripCostAround", {
                date: around.station ? reportedAt(around.station, around.kind) : "",
              })}{" "}
          {around.source ? (
            <>
              {t("chargingSource")}:{" "}
              <LicensedText text={around.source.name} href={around.source.url} />
            </>
          ) : null}
        </p>
      ) : null}
      <form onSubmit={save}>
        <label className="select-row">
          {t("tripCostYours", { unit })}
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min={0.001}
            max={MAX_PRICE}
            placeholder={
              around?.currency === currency ? around.price.toLocaleString(locale) : undefined
            }
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <label className="select-row">
          {t("tripCostCurrency")}
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {[...new Set([...CURRENCIES, currency])].map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
        <label className="select-row">
          {t("tripCostPeople")}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PEOPLE}
            required
            value={people}
            onChange={(e) => setPeople(e.target.value)}
          />
        </label>
        <p className="dialog-note">
          {own ? `${t("tripCostSaved", { date: dateFmt.format(own.at) })} ` : null}
          {t("tripCostOnDevice")} {energy === "electric" ? null : t("tripCostHint")}
        </p>
        <div className="report-actions">
          <button type="button" className="link-button" onClick={() => ref.current?.close()}>
            {t("cancel")}
          </button>
          <button type="submit" className="action primary">
            {t("save")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
