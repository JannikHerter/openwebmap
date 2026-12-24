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
  ...{ mo: "Mo", tu: "Tu", we: "We", th: "Th", fr: "Fr", sa: "Sa", su: "Su" },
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
    if (isObject(v)) out.push(v);
    // (one by one: a list of 200,000 is too long for a call)
    if (typeof v === "object" && v)
      for (const x of Object.values(v).slice(0, 1000)) if (typeof x === "object") queue.push(x);
  }
  return out;
}

/** "09:00", "T09:00:00", "9:00 PM" */
const hhmm = (v: unknown) => {
  const m =
    /^T?(\d{1,2}):([0-5]\d)(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\s*(?:([ap])\.?m\.?)?$/i.exec(
      String(v ?? "").trim(),
    );
  let h = Number(m?.[1]);
  if (!m || h > 24 || (m[3] && (h > 12 || !h))) return undefined;
  if (m[3]) h = (h % 12) + (/p/i.test(m[3]) ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
};

type Days = Map<string, string[]>;
/** The days as OSM writes them; undefined: nobody is open like that. */
function toOsm(byDay: Days): string | undefined {
  const all = [...byDay.values()].flat();
  if (!all.length) return undefined;
  // "05:30–11:00" every day is an evening whose "PM" got lost
  if (all.every((s) => s < "07:00" && s.slice(6) <= "12:00")) return undefined;
  const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  for (const spans of byDay.values()) {
    let last = 0;
    for (const span of [...new Set(spans)].sort()) {
      const [from, to] = [min(span.slice(0, 5)), min(span.slice(6))];
      const end = to > from ? to : to + 1440;
      // (twenty hours are an evening without its "PM", too)
      if (from < last || (end - from > 19 * 60 && end - from < 1439)) return undefined;
      last = end;
    }
  }
  // "Mo-Fr 09:00-18:00", as the hours out of the text are written: pages are compared
  const rules: Array<{ first: string; last: string; spans: string }> = [];
  for (const [i, day] of ORDER.entries()) {
    const known = byDay.get(day);
    if (!known) continue;
    const spans = [...new Set(known)].sort().join(",") || "off";
    const rule = rules.at(-1);
    if (rule && day !== "PH" && rule.last === ORDER[i - 1] && rule.spans === spans) rule.last = day;
    else rules.push({ first: day, last: day, spans });
  }
  return rules
    .map(({ first, last, spans }) => `${first === last ? first : `${first}-${last}`} ${spans}`)
    .join("; ");
}

function fromSpecification(specs: unknown[]): string | undefined {
  const byDay: Days = new Map();
  for (const spec of specs) {
    if (!isObject(spec)) continue;
    // hours of a season or a holiday
    if (spec.validFrom || spec.validThrough) continue;
    const opens = hhmm(spec.opens);
    const closes = hhmm(spec.closes);
    if (!spec.opens && !spec.closes) continue;
    // half a table misleads
    if (!opens || !closes) return undefined;
    for (const d of list(spec.dayOfWeek)) {
      const day =
        DAYS[
          String(d)
            .replace(/^.*[/#]/, "")
            .toLowerCase()
        ];
      // (a day we can't read: half a table misleads, too)
      if (!day) return undefined;
      const spans = byDay.get(day) ?? [];
      // 00:00–00:00 is schema.org's "closed all day"
      if (opens !== closes)
        spans.push(`${opens}-${closes === "00:00" || closes === "23:59" ? "24:00" : closes}`);
      byDay.set(day, spans);
    }
  }
  return toOsm(byDay);
}

/** "Mo-Fr 09:00-18:00": schema.org's text form is a part of OSM's syntax. */
const TEXT =
  /^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*) (\d{2}:\d{2})-(\d{2}:\d{2})$/;

/** Lines about the same days add up ("Mo 11:30-14:00", "Mo 17:00-22:00"), unlike in OSM. */
function fromTexts(texts: string[]): string | undefined {
  const byDay: Days = new Map();
  for (const text of texts) {
    const [, days = "", opens = "", closes = ""] = TEXT.exec(text) ?? [];
    if (!days || opens > "24:00" || closes > "24:00") return undefined;
    for (const part of days.split(",")) {
      const [first = "", last = first, more] = part.split("-");
      if (more) return undefined;
      for (let d = ORDER.indexOf(first), n = 0; n < 7; d = (d + 1) % 7, n++) {
        const day = ORDER[d] as string;
        const span = opens === closes ? [] : [`${opens}-${closes === "00:00" ? "24:00" : closes}`];
        byDay.set(day, [...(byDay.get(day) ?? []), ...span]);
        if (day === last) break;
      }
    }
  }
  return toOsm(byDay);
}

export function extractJsonLd(doc: Doc): Fact[] {
  const found = new Set<string>();
  for (const o of objects(doc)) {
    const spec = fromSpecification(list(o.openingHoursSpecification));
    if (spec) found.add(spec);
    const texts = list(o.openingHours)
      .flatMap((t) => String(t).split(/;\s*/))
      .map((t) => t.trim());
    const said = fromTexts(texts);
    if (said) found.add(said);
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
