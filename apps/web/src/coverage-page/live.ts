/**
 * What only the running server knows, for the page /coverage (coverage-page.ts): the date of the
 * map, how fresh each feed is, and which countries' timetables are loaded. Also the choice of a
 * country. Without this, or when a service doesn't answer, the page says less, never something wrong.
 *
 * The build sends this one file as it is, without the app: nothing but types may be imported.
 */
import type { FeedStatus } from "@openwebmap/shared";

export interface LiveTexts {
  updated: string;
  timetableFiles: string;
  quiet: string;
  quietFrom: string;
  quietSome: string;
}

export interface Freshness {
  /** The newest data (ms). */
  at?: number;
  /** The feeds without current data. */
  quiet: string[];
}

const DAY_S = 86_400;
const ms = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN) || 0;

/**
 * How fresh a country's feeds of one kind are; undefined when nobody knows: no such feed, or the
 * service has just started and hasn't asked it. When a feed counts as dead is its own rule, as
 * for the monitor (scripts/monitor/feeds.py).
 */
export function freshness(
  feeds: FeedStatus[],
  country: string,
  kind: string,
  now: number,
): Freshness | undefined {
  const all = feeds.filter((f) => f.provides.includes(kind));
  const own = all.filter((f) => f.country.toLowerCase() === country);
  let at = 0;
  const quiet: string[] = [];
  // ("EU": one feed for everybody, as the sharing operators')
  const mine = own.length ? own : all.filter((f) => f.country === "EU");
  // Which chargers are free is a feed asked every few minutes, where they stand often another one,
  // asked once a day: that one's date says nothing about the first.
  const quick = mine.filter((f) => f.pollIntervalS <= 3600);
  for (const f of mine) {
    const [success, data] = [ms(f.lastSuccessAt), ms(f.dataAt)];
    if (!success && !f.lastError) continue; // not asked yet
    const old = (time: number, limitS = DAY_S) => now - time > limitS * 1000;
    const news = data && !f.maxDataAgeS ? Math.min(success, data) : success;
    if (!success || old(news, f.maxAgeS) || (f.maxDataAgeS && data && old(data, f.maxDataAgeS)))
      quiet.push(f.name);
    else if (!quick.length || quick.includes(f)) at = Math.max(at, Math.min(data || success, now));
  }
  return at || quiet.length ? { ...(at && { at }), quiet } : undefined;
}

/** "3 minutes ago", and the date once that is longer than a day. */
export function ago(at: number, now: number, lang: string): string {
  const minutes = Math.floor((now - at) / 60_000);
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 24 * 60) return relative.format(-Math.floor(minutes / 60), "hour");
  return new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(at);
}

/** The countries with loaded timetables, and from when to when their files are. */
export function timetableDays(answer: unknown): Map<string, [Date, Date] | undefined> {
  const days = new Map<string, [Date, Date] | undefined>();
  const files = (answer as { files?: { country: string; updated?: string }[] } | undefined)?.files;
  for (const { country, updated } of Array.isArray(files) ? files : []) {
    const known = days.get(country);
    const day = new Date(ms(updated));
    if (!day.getTime()) days.set(country, known);
    else
      days.set(country, [
        known && known[0] < day ? known[0] : day,
        known && known[1] > day ? known[1] : day,
      ]);
  }
  return days;
}

async function ask(path: string): Promise<unknown> {
  try {
    const res = await fetch(path, { signal: AbortSignal.timeout(20_000) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined; // no answer, or an older service's page
  }
}

export async function start(now = Date.now()): Promise<void> {
  const lang = document.documentElement.lang;
  const texts = JSON.parse(document.getElementById("live-texts")?.textContent ?? "") as LiveTexts;
  const countries = [...document.querySelectorAll<HTMLDetailsElement>("#countries > details")];
  const pick = document.getElementById("pick");
  const select = pick?.querySelector("select");
  if (!pick || !select) return;
  let unserved = (_: string) => false;

  /** One country alone and open, or ("") all of them, closed. */
  const show = (code: string) => {
    const known = countries.some((c) => c.id === code) && !unserved(code) ? code : "";
    select.value = known;
    for (const c of countries) {
      c.hidden = unserved(c.id) || (known !== "" && c.id !== known);
      c.open = c.id === known;
    }
  };
  const fromAddress = () => location.hash.slice(1).toLowerCase();
  /** Where the browser's language is spoken: only a first guess, and the choice is right there. */
  const guess = () =>
    navigator.languages
      .map((l) => new Intl.Locale(l).maximize().region?.toLowerCase() ?? "")
      .find((code) => countries.some((c) => c.id === code)) ?? "";
  select.addEventListener("change", () => {
    show(select.value);
    history.replaceState(null, "", select.value ? `#${select.value}` : location.pathname);
  });
  addEventListener("hashchange", () => show(fromAddress()));
  show(fromAddress() || guess());
  pick.hidden = false;

  const region = ask("/tiles/region.json").then((answer) => {
    const { version, countries: served } = (answer ?? {}) as Record<string, unknown>;
    const day = /^(\d{4})(\d\d)(\d\d)$/.exec(String(version));
    const time = document.querySelector("#map-date time");
    if (day && time) {
      const iso = `${day[1]}-${day[2]}-${day[3]}`;
      time.setAttribute("datetime", iso);
      time.textContent = new Intl.DateTimeFormat(lang, {
        dateStyle: "long",
        timeZone: "UTC",
      }).format(new Date(iso));
      (time.parentElement as HTMLElement).hidden = false;
    }
    // a server for fewer countries than the project's own
    if (Array.isArray(served) && countries.some((c) => !served.includes(c.id))) {
      unserved = (code) => code !== "" && !served.includes(code);
      for (const o of [...select.options]) if (unserved(o.value)) o.remove();
      const count = document.getElementById("count");
      if (count) count.textContent = String(select.options.length - 1);
      document.getElementById("topics")?.remove();
      show(select.value || fromAddress());
    }
  });

  const rows = (kinds: (feed: string) => boolean) =>
    countries.flatMap((c) =>
      [...c.querySelectorAll<HTMLElement>("li[data-feed]")].flatMap((row) => {
        const { feed = "" } = row.dataset;
        return kinds(feed) ? [{ row, feed, from: c.dataset.from ?? c.id }] : [];
      }),
    );
  const say = (row: HTMLElement, text: string, quiet = false) => {
    const line = document.createElement("span");
    line.className = quiet ? "live quiet" : "live";
    line.textContent = text;
    row.append(" ", line);
  };

  const feeds = ["traffic", "places", "transit"].map(async (service) => {
    const answer = (await ask(`/api/${service}/v1/sources`)) as { sources?: FeedStatus[] };
    if (!Array.isArray(answer?.sources)) return;
    const { sources } = answer;
    const names = new Intl.ListFormat(lang, { type: "unit", style: "short" });
    for (const { row, feed, from } of rows((kind) => kind !== "timetables")) {
      const found = freshness(sources, from, feed, now);
      if (!found) continue;
      const { at, quiet } = found;
      if (at)
        say(
          row,
          texts.updated.replace("{time}", () => ago(at, now, lang)),
        );
      if (!quiet.length) continue;
      // (the timetables' feeds have no names for people)
      const partly = service === "transit" ? texts.quietSome : texts.quietFrom;
      say(row, at ? partly.replace("{names}", () => names.format(quiet)) : texts.quiet, true);
    }
  });

  const timetables = ask("/api/transit/v1/credits?format=json").then((answer) => {
    const days = timetableDays(answer);
    if (!days.size) return;
    const format = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeZone: "UTC" });
    for (const { row, from } of rows((kind) => kind === "timetables")) {
      const range = days.get(from);
      if (range)
        say(
          row,
          texts.timetableFiles.replace("{date}", () => format.formatRange(...range)),
        );
      else if (!days.has(from)) say(row, texts.quiet, true);
    }
  });

  await Promise.all([region, ...feeds, timetables]);
}

if (document.getElementById("live-texts")) void start();
