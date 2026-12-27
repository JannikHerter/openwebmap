import type { ChargeLocation } from "@openwebmap/shared";

/**
 * What a charging site's operator says besides plugs and prices: whether it takes bank cards, whether it
 * is only for customers, and when it is closed. Pure. Which feed says how much, and how often that is
 * true, was counted in December 2026 (docs/data-sources/charging.md#payment-access-and-hours):
 * - Only a yes about cards counts: where the Dutch feed is silent, OpenStreetMap knows a card payment
 *   fifty times as often as none.
 * - "Always open" is never passed on: where OpenStreetMap has limited hours, the feeds say 24/7 at
 *   half to all of the sites. Hours that are limited are real.
 */
export type SiteDetails = Pick<ChargeLocation, "card" | "customers" | "hours">;

/** OCPI's words for a card reader or terminal at the charge point. */
const READER = new Set(["CHIP_CARD_SUPPORT", "CONTACTLESS_CARD_SUPPORT", "PED_TERMINAL"]);
/** A bank card pays, but maybe only on a website: Tesla (its app), Allego and TotalEnergies say this. */
const CARD = new Set(["CREDIT_CARD_PAYABLE", "DEBIT_CARD_PAYABLE"]);

interface OcpiHours {
  twentyfourseven?: boolean | null;
  /** Weekdays from 1, Monday; times as "07:30". A weekday that is missing is closed. */
  regular_hours?: Array<{
    weekday?: number;
    period_begin?: string;
    period_end?: string;
  }> | null;
}

/** The fields of an OCPI location that say it. */
export interface OcpiDetails {
  opening_times?: OcpiHours | null;
  evses?: Array<{
    status?: string;
    capabilities?: string[] | null;
    parking_restrictions?: string[] | null;
  }>;
}

export function ocpiDetails({ opening_times, evses = [] }: OcpiDetails): SiteDetails {
  const out: SiteDetails = {};
  const points = evses.filter((e) => e.status !== "REMOVED" && e.status !== "PLANNED");
  const can = points.flatMap((e) => e.capabilities ?? []);
  if (can.some((c) => READER.has(c))) out.card = "reader";
  else if (can.some((c) => CARD.has(c))) out.card = "yes";
  if (points.length && points.every((e) => e.parking_restrictions?.includes("CUSTOMERS")))
    out.customers = true;
  const hours = opening_times?.twentyfourseven
    ? undefined
    : weekHours(
        (opening_times?.regular_hours ?? []).map((h) => ({
          day: (h.weekday ?? 0) - 1,
          from: h.period_begin ?? "",
          to: h.period_end ?? "",
        })),
      );
  if (hours) out.hours = hours;
  return out;
}

/** Puts what another station of the same site says into the site's details. */
export function mergeDetails(site: SiteDetails, other: SiteDetails): void {
  if (other.card === "reader" || (other.card && !site.card)) site.card = other.card;
  // for a part of the site it isn't true of all of it
  if (!other.customers) delete site.customers;
  if (other.hours !== site.hours) delete site.hours;
}

/** The details' own keys of something bigger. */
export function detailsOf({ card, customers, hours }: SiteDetails): SiteDetails {
  return { ...(card && { card }), ...(customers && { customers }), ...(hours && { hours }) };
}

export interface OpenRange {
  /** 0: Monday. */
  day: number;
  /** "07:30", "7:30" or "07:30:00". */
  from: string;
  /** At or before `from`: on the next day. */
  to: string;
}

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const DAY = 24 * 60;
const WEEK = 7 * DAY;
/** "00:00–23:59", and France's "00:00-23:57" (15,600 charge points): nobody closes for minutes. */
const SLACK = 5;
/** Open for less in a week isn't believed ("Sunday 23:00–24:00", six Greek sites). */
const LEAST = 2 * 60;

function minutes(time: string): number | undefined {
  const [, h, m] = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time.trim()) ?? [];
  const at = Number(h) * 60 + Number(m);
  return Number(m) < 60 && at <= DAY ? at : undefined;
}

/**
 * Weekly opening times in OpenStreetMap's syntax ("Mo-Fr 07:00-20:00; Sa 08:00-14:00"), which both
 * apps read. Undefined when they are always (however that is written) or when one isn't readable: half
 * of the times would say "closed" when it's open. Hours past midnight are given to the day they are on.
 */
export function weekHours(ranges: OpenRange[]): string | undefined {
  // minutes of the week, as [from, to)
  const open: Array<[number, number]> = [];
  for (const { day, from, to } of ranges) {
    const a = minutes(from);
    const b = minutes(to);
    if (a === undefined || b === undefined || !(day >= 0 && day < 7)) return undefined;
    // the same time twice is a whole day at midnight, else a mistake
    if (a % DAY === b % DAY && a % DAY) return undefined;
    const start = day * DAY + a;
    const end = day * DAY + (b <= a ? b + DAY : b);
    open.push([start, Math.min(end, WEEK)]);
    if (end > WEEK) open.push([0, end - WEEK]);
  }
  open.sort((x, y) => x[0] - y[0]);
  const joined: Array<[number, number]> = [];
  for (const [a, b] of open) {
    const last = joined.at(-1);
    if (last && a - last[1] <= SLACK) last[1] = Math.max(last[1], b);
    else joined.push([a, b]);
  }
  const [first] = joined;
  if (!first || (joined.length === 1 && first[0] <= SLACK && first[1] >= WEEK - SLACK))
    return undefined;
  if (joined.reduce((sum, [a, b]) => sum + b - a, 0) < LEAST) return undefined;
  const clock = (at: number) =>
    `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
  const days = DAYS.map((_, d) =>
    joined
      .flatMap(([a, b]) => {
        let from = Math.max(0, a - d * DAY);
        let to = Math.min(DAY, b - d * DAY);
        if (from <= SLACK) from = 0;
        if (to >= DAY - SLACK) to = DAY;
        return to - from > SLACK ? [`${clock(from)}-${clock(to)}`] : [];
      })
      .join(","),
  );
  const rules: string[] = [];
  for (let d = 0; d < 7; ) {
    let end = d;
    while (end < 6 && days[end + 1] === days[d]) end++;
    if (days[d]) rules.push(`${DAYS[d]}${end > d ? `-${DAYS[end]}` : ""} ${days[d]}`);
    d = end + 1;
  }
  return rules.join("; ") || undefined;
}
