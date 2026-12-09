/**
 * How many places get at least one photo on their card? Samples the nearest places of each
 * category around a few city centres (from the geocoder's reverse search, the same query as
 * the web app's nearby list, so not biased towards well-known places) and asks a places
 * service for their media, with the same parameters the web app sends.
 *
 *   node apps/places/scripts/photo-coverage.ts --places http://127.0.0.1:18491 \
 *     [--geocoder http://localhost:2322] [--per 10] [--out data/photo-coverage/run.json]
 *   node apps/places/scripts/photo-coverage.ts --report data/photo-coverage/run.json
 *
 * Requests run two at a time (and wait out the service's per-client limit): every uncached place costs the places service one Panoramax
 * search and, with a Wikidata link, a few Wikimedia requests.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    places: { type: "string", default: "http://127.0.0.1:8091" },
    geocoder: { type: "string", default: "http://localhost:2322" },
    per: { type: "string", default: "10" },
    out: { type: "string" },
    cities: { type: "string" },
    /** Print the table of an earlier run's --out file instead of running. */
    report: { type: "string" },
  },
});

const CITIES: Record<string, [number, number]> = {
  berlin: [13.4132, 52.4999], // Kreuzberg/Mitte
  koeln: [6.9578, 50.9375],
  freiburg: [7.8494, 47.9959],
  amsterdam: [4.8952, 52.3702],
  utrecht: [5.1214, 52.0907],
  brussel: [4.3517, 50.8466],
  gent: [3.7253, 51.0543],
  luxembourg: [6.1296, 49.6116],
};

const CATEGORIES: Record<string, string> = {
  restaurant: "amenity:restaurant",
  cafe: "amenity:cafe",
  fast_food: "amenity:fast_food",
  bar: "amenity:bar",
  supermarket: "shop:supermarket",
  bakery: "shop:bakery",
  clothes: "shop:clothes",
  pharmacy: "amenity:pharmacy",
  hotel: "tourism:hotel",
  museum: "tourism:museum",
  station: "railway:station",
  worship: "amenity:place_of_worship",
};

interface Feature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    osm_type?: string;
    osm_id?: number;
    osm_value?: string;
    extra?: Record<string, string>;
  };
}

interface Media {
  photos: Array<{ kind: string; source: string; sourceUrl: string; url: string; via?: string }>;
}

export interface Sample {
  city: string;
  category: string;
  name: string;
  osm: string;
  lngLat: [number, number];
  tags: Record<string, string>;
  photos?: Media["photos"];
  error?: string;
}

async function nearby(center: [number, number], tag: string, limit: number): Promise<Feature[]> {
  const params = new URLSearchParams({
    lon: String(center[0]),
    lat: String(center[1]),
    radius: "2",
    limit: String(limit * 2),
    lang: "en",
  });
  params.append("osm_tag", tag);
  const res = await fetch(`${args.geocoder}/reverse?${params}`);
  if (!res.ok) throw new Error(`geocoder: HTTP ${res.status}`);
  const json = (await res.json()) as { features: Feature[] };
  return json.features.filter((f) => f.properties.name && !/^-?\d/.test(f.properties.name));
}

/** The query the web app sends (apps/web/src/place/PlaceMedia.tsx). */
function mediaParams(s: Sample): URLSearchParams {
  const p = new URLSearchParams({
    lat: s.lngLat[1].toFixed(6),
    lon: s.lngLat[0].toFixed(6),
    lang: "en",
  });
  const t = s.tags;
  if (t.wikidata) p.set("wikidata", t.wikidata);
  if (t.wikipedia) p.set("wikipedia", t.wikipedia);
  if (t.image) p.set("image", t.image);
  if (t.wikimedia_commons) p.set("commons", t.wikimedia_commons);
  // all of the object's Panoramax keys (apps/web/src/place/panoramax.ts)
  const panoramax = ["panoramax", "panoramax:0", "panoramax:1", "panoramax:2", "panoramax:3"]
    .map((k) => t[k]?.trim())
    .filter(Boolean)
    .join(";");
  if (panoramax) p.set("panoramax", panoramax);
  // both names, as the card sends them
  const names = [...new Set([s.name, t.name].filter(Boolean))].join(" / ");
  if (names) p.set("name", names);
  return p;
}

const getMedia = (s: Sample) =>
  fetch(`${args.places}/v1/media?${mediaParams(s)}`, { signal: AbortSignal.timeout(30_000) });

async function main() {
  const per = Number(args.per);
  const cities = args.cities ? args.cities.split(",") : Object.keys(CITIES);
  const samples: Sample[] = [];
  for (const city of cities) {
    const center = CITIES[city];
    if (!center) throw new Error(`unknown city ${city}`);
    for (const [category, tag] of Object.entries(CATEGORIES)) {
      const features = (await nearby(center, tag, per)).slice(0, per);
      for (const f of features) {
        samples.push({
          city,
          category,
          name: f.properties.name ?? "",
          osm: `${f.properties.osm_type}${f.properties.osm_id}`,
          lngLat: f.geometry.coordinates,
          tags: f.properties.extra ?? {},
        });
      }
    }
  }
  console.error(`${samples.length} places`);

  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < samples.length) {
      const s = samples[next++];
      if (!s) break;
      try {
        let res = await getMedia(s);
        // the service allows 60 lookups a minute per client: wait for the window to pass
        for (let i = 0; res.status === 429 && i < 10; i++) {
          await new Promise((r) => setTimeout(r, 5000));
          res = await getMedia(s);
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        s.photos = ((await res.json()) as Media).photos;
      } catch (err) {
        s.error = String(err);
      }
      done += 1;
      if (done % 50 === 0) console.error(`${done}/${samples.length}`);
    }
  };
  await Promise.all([worker(), worker()]);

  if (args.out) writeFileSync(args.out, JSON.stringify(samples, null, 1));
  report(samples);
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");

export function report(samples: Sample[]) {
  const rows: string[] = [
    "| category | places | any photo | own photo¹ | street only² | via name match³ | photos per place⁴ | wikidata | image/commons | panoramax/mapillary tag |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  const groups = new Map<string, Sample[]>();
  for (const s of samples) groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
  groups.set("all", samples);
  for (const [category, list] of groups) {
    const ok = list.filter((s) => s.photos);
    const any = ok.filter((s) => s.photos?.length).length;
    const own = ok.filter((s) => s.photos?.some((p) => p.kind !== "street")).length;
    const street = ok.filter(
      (s) => s.photos?.length && s.photos.every((p) => p.kind === "street"),
    ).length;
    const nearby = ok.filter((s) => s.photos?.some((p) => p.via === "nearby")).length;
    const withOwn = ok.filter((s) => s.photos?.some((p) => p.kind !== "street"));
    const perPlace = withOwn.length
      ? (
          withOwn.reduce(
            (n, s) => n + (s.photos?.filter((p) => p.kind !== "street").length ?? 0),
            0,
          ) / withOwn.length
        ).toFixed(1)
      : "-";
    const wd = list.filter((s) => s.tags.wikidata).length;
    const img = list.filter((s) => s.tags.image || s.tags.wikimedia_commons).length;
    const pmx = list.filter((s) => s.tags.panoramax || s.tags.mapillary).length;
    rows.push(
      `| ${category} | ${list.length} | ${pct(any, ok.length)} | ${pct(own, ok.length)} | ${pct(street, ok.length)} | ${pct(nearby, ok.length)} | ${perPlace} | ${pct(wd, list.length)} | ${pct(img, list.length)} | ${pct(pmx, list.length)} |`,
    );
  }
  const failed = samples.filter((s) => s.error).length;
  console.log(rows.join("\n"));
  console.log(
    `\n¹ a photo of the place itself (Commons, a tagged picture) ² only street-level pictures that look at it ³ a Commons file taken nearby whose title names the place ⁴ own photos of the places that have any${failed ? `\n${failed} requests failed` : ""}`,
  );
}

if (import.meta.main) {
  if (args.report) report(JSON.parse(readFileSync(args.report, "utf8")) as Sample[]);
  else await main();
}
