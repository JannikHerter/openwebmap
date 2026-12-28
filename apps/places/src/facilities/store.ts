import type { Facility, Position } from "@openwebmap/shared";
import { countryAt } from "@openwebmap/shared/countries";
import { Feed } from "@openwebmap/shared/feeds";
import { distanceM } from "@openwebmap/shared/geo";
import { servedCountries } from "../region.ts";
import { type Register, registers } from "./registers.ts";

const DAY = 86400;
const fields = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function graz(csv: string) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "XCoord;YCoord;OBJECTID;NAME;ANSCHRIFT;PLZ;ORT;KATEGORIE;PHI;LAM")
    throw Error("Graz CSV columns changed");
  return lines.flatMap((line) => {
    const row = line.split(";");
    if (row.length !== 10 || line.includes('"')) return [];
    const p = Object.fromEntries(header.split(";").map((key, i) => [key, row[i]]));
    const decimal = (s: string) => (/^\d+,\d+$/.test(s) ? Number(s.replace(",", ".")) : NaN);
    return [
      {
        properties: p,
        geometry: { type: "Point", coordinates: [decimal(p.LAM ?? ""), decimal(p.PHI ?? "")] },
      },
    ];
  });
}

/** Reject partial exports. Keep only single sites in the register's own area. */
export function parseFacilities(
  source: Register,
  body: string,
  date = "",
  expected?: number,
): Facility[] {
  const data: unknown = source.id === "graz-toilets" ? { features: graz(body) } : JSON.parse(body);
  const doc = fields(data);
  const rows = source.catalog ? data : doc.features;
  const count = expected ?? doc.numberMatched ?? doc.totalFeatures;
  if (
    !Array.isArray(rows) ||
    (count !== undefined && rows.length !== count) ||
    (doc.numberReturned !== undefined && doc.numberReturned !== rows.length)
  )
    throw Error("Incomplete facility register");
  const [w, s, e, n] = source.bounds;
  const byId = new Map<string, Facility | null>();
  for (const row of rows) {
    const f = fields(row),
      geometry = fields(f.geometry),
      point = fields(f.geo_point_2d);
    let at = geometry.coordinates;
    if (source.catalog) at = [point.lon, point.lat];
    else if (
      source.id === "rivm-water" &&
      geometry.type === "MultiPoint" &&
      Array.isArray(at) &&
      at.length === 1
    )
      at = at[0];
    else if (geometry.type !== "Point") continue;
    if (!Array.isArray(at) || at.length !== 2) continue;
    const [x, y] = at;
    if (typeof x !== "number" || typeof y !== "number" || !(x >= w && x <= e && y >= s && y <= n))
      continue;
    const lngLat: Position = [x, y];
    // The Dutch WFS also contains taps across the Belgian border.
    if (source.country === "NL" && countryAt(lngLat) !== "nl") continue;
    const entry = source.entry(source.catalog ? f : fields(f.properties), lngLat, date);
    if (!entry?.key || !entry.location) continue;
    const { key, ...attrs } = entry;
    const id = `facility:${source.id}:${key}`;
    byId.set(
      id,
      byId.has(id)
        ? null
        : {
            id,
            lngLat,
            kind: source.kind,
            credit: source.credit,
            ...(source.duplicateM ? { duplicateM: source.duplicateM } : {}),
            ...attrs,
          },
    );
  }
  return [...byId.values()].filter((f): f is Facility => f !== null);
}

async function download(url: string, agent: string, get: typeof fetch) {
  const res = await get(url, {
    headers: { "user-agent": agent },
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  });
  if (!res.ok || !res.body) throw Error(`HTTP ${res.status}`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > 5_000_000) throw Error("Oversized register");
    chunks.push(Buffer.from(chunk));
  }
  return { body: Buffer.concat(chunks).toString(), modified: res.headers.get("last-modified") };
}

export class FacilityStore {
  private readonly sources = registers.map((source) => {
    const { id, kind, country, publisher, license, homepage, credit } = source;
    const feed = new Feed({
      id,
      name: `${publisher} · ${kind}`,
      country,
      publisher,
      license,
      homepage,
      attribution: credit,
      provides: [kind],
      pollIntervalS: DAY,
      maxAgeS: 3 * DAY,
      maxDataAgeS: (source.catalog ? 14 : 365) * DAY,
    });
    return { source, feed, items: [] as Facility[], until: 0 };
  });
  feeds() {
    return this.sources
      .filter((r) => servedCountries().includes(r.source.country.toLowerCase()))
      .map((r) => r.feed);
  }

  async refresh(agent: string, get = fetch) {
    const active = this.feeds();
    // Serial, including the two datasets on each of the Berlin and Paris servers.
    for (const record of this.sources) {
      const { source, feed } = record;
      if (
        !active.includes(feed) ||
        (feed.attemptedAt &&
          Date.now() - feed.attemptedAt < (feed.status.lastError ? 3600 : DAY) * 1000)
      )
        continue;
      await feed
        .watch(async () => {
          let dataAt: number | undefined, expected: number | undefined;
          if (source.catalog) {
            const catalog = JSON.parse((await download(source.catalog, agent, get)).body).metas
              .default;
            dataAt = Date.parse(catalog.modified);
            expected = catalog.records_count;
            if (
              !Number.isSafeInteger(expected) ||
              catalog.license !== "Open Database License (ODbL)"
            )
              throw Error("Unexpected Paris metadata");
          }
          const { body, modified } = await download(source.url, agent, get);
          if (source.id === "graz-toilets") dataAt = Date.parse(modified ?? "");
          const now = Date.now();
          const expiry =
            dataAt === undefined ? Infinity : dataAt + (feed.status.maxDataAgeS ?? 0) * 1000;
          if (!(expiry > now) || (dataAt !== undefined && dataAt > now + 300000))
            throw Error("Invalid or stale facility register date");
          const items = parseFacilities(
            source,
            body,
            dataAt ? new Date(dataAt).toISOString().slice(0, 10) : "",
            expected,
          );
          if (!items.length || (record.until > now && items.length < record.items.length / 2))
            throw Error("Empty or unexpectedly short register");
          record.items = items;
          record.until = Math.min(expiry, now + 3 * DAY * 1000);
          feed.ok(items.length, { dataAt });
        })
        .catch((e) => console.warn(source.id, String(e)));
    }
  }

  start(agent: string) {
    const poll = async () => {
      await this.refresh(agent);
      setTimeout(poll, 3600000).unref();
    };
    void poll();
  }

  private current() {
    const active = this.feeds();
    return this.sources.filter((r) => r.until > Date.now() && active.includes(r.feed));
  }

  /** Complete transformed databases, offered separately under ODbL 4.6. */
  paris() {
    return this.current()
      .filter((r) => r.source.catalog)
      .map(({ source, items }) => ({
        source: source.homepage,
        license: "https://opendatacommons.org/licenses/odbl/1-0/",
        items,
      }));
  }

  nearby(center: Position, km: number) {
    const out: Facility[] = [];
    for (const { items, source } of this.current()) {
      const [w, s, e, n] = source.bounds;
      if (
        center[0] < w - 0.5 ||
        center[0] > e + 0.5 ||
        center[1] < s - 0.25 ||
        center[1] > n + 0.25
      )
        continue;
      const near = items.flatMap((item) => {
        if (Math.abs(item.lngLat[1] - center[1]) > km / 110) return [];
        const d = distanceM(item.lngLat, center);
        return d <= km * 1000 ? [{ d, item }] : [];
      });
      out.push(
        ...near
          .sort((a, b) => a.d - b.d)
          .slice(0, 100)
          .map((row) => row.item),
      );
    }
    return out;
  }
}
