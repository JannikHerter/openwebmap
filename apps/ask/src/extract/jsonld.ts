import type { Doc } from "../crawl/site.ts";
import type { Fact } from "../facts.ts";

/** schema.org data a page carries about its business: the opening hours. Pure. */

type Json = Record<string, unknown>;

const DAYS: Record<string, string> = {
  monday: "Mo",
  tuesday: "Tu",
  wednesday: "We",
  thursday: "Th",
  friday: "Fr",
  saturday: "Sa",
  sunday: "Su",
  publicholidays: "PH",
};
const ORDER = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su", "PH"];

const list = (v: unknown): unknown[] =>
  Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Every object in the page's JSON-LD (graphs and nested parts), a few thousand at most. */
export function objects(doc: Doc): Json[] {
  const out: Json[] = [];
  const queue: unknown[] = [];
  for (const text of doc.jsonLd)
    try {
      queue.push(JSON.parse(text.trim().replace(/^<!--|-->$|;$/g, "")));
    } catch {
      // broken JSON is common; the text of the page has to do
    }
  for (let i = 0; i < queue.length && i < 5000; i++) {
    const v = queue[i];
    if (Array.isArray(v)) queue.push(...v.slice(0, 1000));
    else if (isObject(v)) {
      out.push(v);
      queue.push(...Object.values(v).filter((x) => typeof x === "object"));
    }
  }
  return out;
}

const hhmm = (v: unknown) => {
  const m = /^T?(\d{1,2}):(\d{2})/.exec(String(v ?? ""));
  return m && Number(m[1]) <= 24 ? `${(m[1] ?? "").padStart(2, "0")}:${m[2]}` : undefined;
};

function fromSpecification(specs: unknown[]): string | undefined {
  const byDay = new Map<string, string[]>();
  for (const spec of specs) {
    if (!isObject(spec)) continue;
    // hours of a season or a holiday
    if (spec.validFrom || spec.validThrough) continue;
    const opens = hhmm(spec.opens);
    const closes = hhmm(spec.closes);
    if (!opens || !closes) continue;
    for (const d of list(spec.dayOfWeek)) {
      const day =
        DAYS[
          String(d)
            .replace(/^.*[/#]/, "")
            .toLowerCase()
        ];
      if (!day) continue;
      const spans = byDay.get(day) ?? [];
      // 00:00–00:00 is schema.org's "closed all day"
      if (opens !== closes)
        spans.push(`${opens}-${closes === "00:00" || closes === "23:59" ? "24:00" : closes}`);
      byDay.set(day, spans);
    }
  }
  const all = [...byDay.values()].flat();
  if (!all.length) return undefined;
  // "05:30–11:00" every day is an evening whose "PM" got lost
  if (all.every((s) => s < "07:00" && s.slice(6) <= "12:00")) return undefined;
  return ORDER.filter((d) => byDay.has(d))
    .map((d) => `${d} ${[...new Set(byDay.get(d))].sort().join(",") || "off"}`)
    .join("; ");
}

/** "Mo-Fr 09:00-18:00": schema.org's text form is a part of OSM's syntax. */
const TEXT = /^((Mo|Tu|We|Th|Fr|Sa|Su)([-,](Mo|Tu|We|Th|Fr|Sa|Su))*) \d{2}:\d{2}-\d{2}:\d{2}$/;

export function extractJsonLd(doc: Doc): Fact[] {
  const found = new Set<string>();
  for (const o of objects(doc)) {
    const spec = fromSpecification(list(o.openingHoursSpecification));
    if (spec) found.add(spec);
    const texts = list(o.openingHours)
      .flatMap((t) => String(t).split(/;\s*/))
      .map((t) => t.trim());
    if (texts.length && texts.every((t) => TEXT.test(t))) found.add(texts.join("; "));
  }
  // two sets: a chain's page about several branches, or one of them is old
  const [value] = found;
  if (found.size !== 1 || !value) return [];
  return [
    {
      type: "hours",
      value,
      url: doc.url,
      quote: "schema.org openingHours",
      seen: doc.fetchedAt.slice(0, 10),
    },
  ];
}
