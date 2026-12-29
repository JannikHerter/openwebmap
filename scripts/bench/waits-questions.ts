// The questions of waits.ts: a fixed set, so that today's answer times can be compared with those
// after the next country, engine or version. Requests as the web app sends them:
// change them together. A search is one of up to five requests that a letter typed starts, so people
// wait at least this long.
import { roundRequests } from "../../apps/geocoder/eval/bench.ts";
import { queryString } from "../../apps/geocoder/eval/common.ts";
import { SOURCES_PARAM } from "../../apps/web/src/charging/sources.ts";
import { EUROPE } from "./stack/places.ts";
import { bikeRoute, CAR_COSTING, type LngLat, walkRoute } from "./valhalla-requests.ts";

export const SERVICES = ["search", "route", "transit", "places", "traffic", "tiles"] as const;
export type Service = (typeof SERVICES)[number];

export interface Question {
  id: string;
  kind: string;
  service: Service;
  /** the gateway's path */
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** the question that follows from the answer */
  next?: (answer: unknown) => Question | undefined;
}

const SEVEN = new Set(["de", "nl", "be", "lu", "at", "ch", "li"]);

function city(name: string): LngLat {
  const c = EUROPE.find((x) => x.name === name);
  if (!c) throw new Error(`no city ${name} in stack/places.ts`);
  return c.at;
}

/** The next Tuesday to Thursday that is at least two days away, 7:00 UTC: an ordinary timetable. */
export function travelDay(now: Date): string {
  const d = new Date(now.getTime() + 2 * 86_400_000);
  while (![2, 3, 4].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return `${d.toISOString().slice(0, 10)}T07:00:00Z`;
}

// kind | countries | the map is on | what is typed
const TYPED = `
address|de|Köln|Invalidenstraße 50 Berlin
address|de|München|Leopoldstr. 12
address|de|Hamburg|Reeperbahn 1, 20359 Hamburg
address|nl|Amsterdam|Damrak 1 Amsterdam
address|nl|Utrecht|Oudegracht 158
address|be|Brussel|Rue Neuve 20 Bruxelles
address|be|Antwerpen|Meir 50 Antwerpen
address|lu|Luxembourg|Grand-Rue 12 Luxembourg
address|at|Wien|Mariahilfer Straße 100 Wien
address|at|Graz|Herrengasse 16 Graz
address|ch|Zürich|Bahnhofstrasse 70 Zürich
address|ch|Genève|Rue du Rhône 30 Genève
address|fr|Paris|10 Rue de Rivoli Paris
address|gb|London|221B Baker Street London
address|es|Madrid|Gran Vía 28 Madrid
address|it|Roma|Via del Corso 300 Roma
address|pl|Warszawa|Marszałkowska 10 Warszawa
address|se|Stockholm|Drottninggatan 50 Stockholm
address|ro|București|Calea Victoriei 100 București
address|gr|Athina|Ερμού 20 Αθήνα
address, mistyped|de|Köln|Invaildenstraße 50 Berlin
address, mistyped|de|Berlin|Hautpstraße 12 Berlin
address, mistyped|de|München|Loepoldstraße 12 München
address, mistyped|de|Hamburg|Reepebrahn 1 Hamburg
address, mistyped|nl|Amsterdam|Kiezersgracht 100 Amsterdam
address, mistyped|be|Antwerpen|Violierstraat 80 Bruggge
address, mistyped|lu|Luxembourg|Avenue de la Lieberté 20 Luxembourg
address, mistyped|at|Wien|Mariahlifer Straße 100 Wien
address, mistyped|ch|Zürich|Bahnohfstrasse 70 Zürich
address, mistyped|fr|Paris|Boulevard Hausmsann 40 Paris
address, mistyped|es|Madrid|Calle de Aclalá 50 Madrid
address, mistyped|it|Milano|Corso Beunos Aires 20 Milano
address, mistyped|pl|Kraków|Floraińska 15 Kraków
address, mistyped|cz|Praha|Vinorhadská 20 Praha
address, mistyped|dk|København|Vestebrogade 40 København
place, near|de|Berlin|Brandenburger Tor
place, near|de|Köln|Kölner Dom
place, near|nl|Rotterdam|Markthal
place, near|at|Wien|Naschmarkt
place, near|ch|Bern|Zytglogge
place, near|fr|Paris|Louvre
place, near|it|Roma|Colosseo
place, near|pt|Lisboa|Torre de Belém
place, near|cz|Praha|Karlův most
place, near|no|Oslo|Operahuset
place, far|de|Freiburg|Hamburg Hauptbahnhof
place, far|nl|Amsterdam|Schloss Neuschwanstein
place, far|be|Brussel|Zugspitze
place, far|at|Wien|Amsterdam Centraal
place, far|ch|Zürich|Berlin
place, far|de|Berlin|Sagrada Família
place, far|de|Köln|Buckingham Palace
place, far|fr|Lyon|Kraków
place, far|es|Sevilla|Tallinn
place, far|se|Umeå|Athens
place, mistyped|de|Berlin|Brandenbruger Tor
place, mistyped|de|Köln|Kölnner Dom
place, mistyped|nl|Amsterdam|Rjiksmuseum
place, mistyped|at|Wien|Schönnbrunn
place, mistyped|be|Brussel|Atomuim
place, mistyped|es|Barcelona|Sagarda Familia
place, mistyped|gb|London|Buckingam Palace
place, mistyped|it|Milano|Doumo di Milano
other language or script|de|Berlin|Munich
other language or script|de|Berlin|Кёльн
other language or script|at|Wien|Vienna Airport
other language or script|ch|Zürich|Genf
other language or script|bg|Sofia|София
other language or script|gr|Athina|Ακρόπολη
other language or script|rs|Beograd|Београд
other language or script|de|Berlin|Варшава
chain|nl|Utrecht|Albert Heijn
chain|ch|Bern|Coop
chain|gb|London|Tesco
nothing found|de|Berlin|xqzvkw
nothing found|nl|Amsterdam|Qwrtzpstraat 9999
nothing found|at|Wien|zzyzx blörgh 12
nothing found|es|Madrid|kjhgfdsa qwpoei
`;

// a kind of place near the map's middle (nearbyStep): countries | city | its tags (categories.ts)
const NEARBY = `
de|Berlin|amenity:pharmacy,shop:chemist,healthcare:pharmacy
de|München|shop:bakery
nl|Utrecht|shop:supermarket,shop:convenience,shop:greengrocer
at|Graz|shop:supermarket,shop:convenience,shop:greengrocer
ch|Bern|amenity:restaurant,amenity:fast_food,amenity:food_court
fr|Paris|amenity:pharmacy,shop:chemist,healthcare:pharmacy
pl|Warszawa|amenity:pharmacy,shop:chemist,healthcare:pharmacy
se|Umeå|shop:supermarket,shop:convenience,shop:greengrocer
`;

/** Typed letter by letter. The biased question of every letter counts, the first one everybody waits for. */
const LETTERS = `
de|Köln|Alexanderplatz Berlin
de|Berlin|Kantstraße 100
nl|Amsterdam|Vondelpark
at|Wien|Stephansplatz
ch|Zürich|Bahnhofstrasse 1
fr|Paris|Tour Eiffel
es|Madrid|Plaza Mayor
pl|Kraków|Rynek Główny
`;

// kind | countries of the way | mode | cities
const TRIPS = `
car, 80–150 km|de|auto|Köln,Dortmund
car, 80–150 km|nl|auto|Amsterdam,Rotterdam
car, 80–150 km|be de|auto|Liège,Köln
car, 80–150 km|at|auto|Salzburg,Innsbruck
car, 80–150 km|ch|auto|Zürich,Bern
car, 80–150 km|fr|auto|Lyon,Clermont-Ferrand
car, 80–150 km|at sk|auto|Wien,Bratislava
car, 80–150 km|it|auto|Milano,Torino
car, 400–700 km|de|auto|Köln,München
car, 400–700 km|de|auto|Berlin,Frankfurt
car, 400–700 km|nl de|auto|Amsterdam,Berlin
car, 400–700 km|be ch|auto|Brussel,Zürich
car, 400–700 km|de at|auto|Nürnberg,Wien
car, 400–700 km|es|auto|Madrid,Barcelona
car, 400–700 km|fr|auto|Paris,Lyon
car, 400–700 km|ro|auto|București,Cluj-Napoca
car, over 900 km|de at|auto|Hamburg,Wien
car, over 900 km|nl at|auto|Amsterdam,Graz
car, over 900 km|nl ch|auto|Groningen,Lugano
car, over 900 km|fr de|auto|Paris,Berlin
car, over 900 km|es it|auto|Madrid,Roma
car, over 900 km|pt fi|auto|Lisboa,Helsinki
car, over 900 km|gb it|auto|London,Napoli
car, with stops|de|auto|Berlin,Leipzig,Nürnberg,München
car, with stops|nl be|auto|Amsterdam,Utrecht,Antwerpen,Brussel
car, with stops|ch at|auto|Zürich,Vaduz,Innsbruck,Salzburg
car, with stops|fr|auto|Paris,Lyon,Marseille
bike, 60–250 km|de|bicycle|Köln,Dortmund
bike, 60–250 km|nl|bicycle|Rotterdam,Amsterdam
bike, 60–250 km|be|bicycle|Brussel,Antwerpen
bike, 60–250 km|de|bicycle|Hamburg,Rostock
bike, 60–250 km|fr|bicycle|Lyon,Clermont-Ferrand
trip, city|de|transit|Berlin
trip, city|de|transit|Hamburg
trip, city|de|transit|München
trip, city|de|transit|Köln
trip, city|nl|transit|Amsterdam
trip, city|nl|transit|Utrecht
trip, city|be|transit|Brussel
trip, city|at|transit|Wien
trip, city|ch|transit|Zürich
trip, city|lu|transit|Luxembourg
trip, city|fr|transit|Paris
trip, city|pl|transit|Warszawa
trip, 80–300 km|de|transit|Köln,Dortmund
trip, 80–300 km|de|transit|Hamburg,Rostock
trip, 80–300 km|nl|transit|Amsterdam,Groningen
trip, 80–300 km|ch|transit|Zürich,Genève
trip, 80–300 km|be|transit|Antwerpen,Liège
trip, 80–300 km|se|transit|Göteborg,Stockholm
trip, over 400 km|de|transit|Berlin,München
trip, over 400 km|de|transit|Rostock,Freiburg
trip, over 400 km|de|transit|Hamburg,Stuttgart
trip, over 400 km|fr|transit|Lille,Marseille
trip, across a border|nl de|transit|Amsterdam,Berlin
trip, across a border|be de|transit|Brussel,Köln
trip, across a border|ch de|transit|Zürich,München
trip, across a border|lu de|transit|Luxembourg,Frankfurt
trip, across a border|fr de|transit|Paris,Frankfurt
trip, across a border|cz at|transit|Praha,Wien
`;

const rows = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("|") as [string, string, string, string]);

const ll = (p: LngLat) => `${p[1]},${p[0]}`;
const near = (p: LngLat, east: number, north: number): LngLat => [
  Number((p[0] + east).toFixed(5)),
  Number((p[1] + north).toFixed(5)),
];

function typed(text: string, at: LngLat) {
  const bias = {
    lon: at[0].toFixed(5),
    lat: at[1].toFixed(5),
    zoom: "12",
    location_bias_scale: "0.3",
  };
  // the question with the map's position: a round's others run next to it
  const r = roundRequests(text, bias, "de")[0];
  return `/api/search/api?${queryString(r?.params ?? {})}`;
}

function drive(places: LngLat[], mode: string): unknown {
  const body = { units: "kilometers", language: "de-DE" };
  return {
    locations: places.map(([lon, lat]) => ({ lon, lat, type: "break" })),
    costing: mode,
    costing_options:
      mode === "auto" ? CAR_COSTING : { bicycle: { use_ferry: 0.5, bicycle_type: "Hybrid" } },
    directions_options: body,
    // (Valhalla has no alternatives for a way with stops)
    ...(places.length === 2 ? { alternates: 2 } : {}),
    ...(mode === "auto" ? { date_time: { type: 0 } } : { elevation_interval: 30 }),
    admin_crossings: true,
  };
}

function trip(id: string, kind: string, from: LngLat, to: LngLat, time: string): Question {
  const query = new URLSearchParams({
    fromPlace: ll(from),
    toPlace: ll(to),
    arriveBy: "false",
    maxPreTransitTime: "900",
    maxPostTransitTime: "900",
    directModes: "WALK",
    maxDirectTime: "3600",
    language: "de",
    numItineraries: "5",
    searchWindow: "3600",
    detailedTransfers: "false",
    joinInterlinedLegs: "false",
    // (the apps' list of connections asks for it: a good part of the work)
    missedChanges: "true",
    time,
  });
  const at = (cursor?: string) => {
    const q = new URLSearchParams(query);
    if (cursor) q.set("pageCursor", cursor);
    return `/api/transit/v6/plan?${q}`;
  };
  return {
    id,
    kind,
    service: "transit",
    path: at(),
    next: (answer) => {
      const cursor = (answer as { nextPageCursor?: string }).nextPageCursor;
      if (!cursor) return undefined;
      return { id: `${id} later`, kind: "trip, “Later”", service: "transit", path: at(cursor) };
    },
  };
}

/** All questions, or only those within the seven countries of a small setup. */
export function questions(seven: boolean, time: string): Question[] {
  const here = (countries: string) => !seven || countries.split(" ").every((c) => SEVEN.has(c));
  const out: Question[] = [];
  const put = (kind: string, service: Service, id: string, path: string, more = {}) =>
    out.push({ id: `${kind}: ${id}`, kind, service, path, ...more });

  for (const [countries, from, text] of rows(LETTERS) as unknown as [string, string, string][]) {
    if (!here(countries)) continue;
    const chars = [...text];
    for (let n = 1; n <= chars.length; n++) {
      const part = chars.slice(0, n).join("");
      if (part.trim() === part) put("each letter", "search", part, typed(part, city(from)));
    }
  }
  for (const [kind, countries, from, text] of rows(TYPED))
    if (here(countries)) put(kind, "search", `${text} (${from})`, typed(text, city(from)));

  for (const [countries, name, tags] of rows(NEARBY) as unknown as [string, string, string][]) {
    if (!here(countries)) continue;
    const [lon, lat] = city(name);
    const q = new URLSearchParams({
      lon: lon.toFixed(6),
      lat: lat.toFixed(6),
      radius: "1",
      limit: "50",
      lang: "de",
      radius_steps: "3,8,20",
      min_results: "20",
    });
    for (const tag of tags.split(",")) q.append("osm_tag", tag);
    put("category nearby", "search", `${tags.split(",")[0]} (${name})`, `/api/search/reverse?${q}`);
  }

  const cities = EUROPE.filter((c) => here(c.country) && !["ua", "by"].includes(c.country));
  // every other city, in the order of the table: capitals and smaller ones
  const some = cities.filter((_, i) => i % (seven ? 1 : 3) === 0);
  for (const c of some) {
    const [lon, lat] = near(c.at, 0.004, 0.003);
    put(
      "what is here",
      "search",
      c.name,
      `/api/search/reverse?lon=${lon}&lat=${lat}&limit=1&lang=de&radius=0.3`,
    );
    const hop = [c.at, near(c.at, 0.09, 0.06)];
    put("car, in a city", "route", c.name, "/api/route/route", { body: drive(hop, "auto") });
    const always = () => 0.5;
    const only = [{ name: c.name, at: c.at, weight: 1 }];
    put("bike, in a city", "route", c.name, "/api/route/route", {
      body: { ...bikeRoute(always, only).body, admin_crossings: true },
    });
    put("walk", "route", c.name, "/api/route/route", {
      body: { ...walkRoute(always, only).body, admin_crossings: true },
    });
    put(
      "departures",
      "transit",
      c.name,
      `/api/transit/v6/stoptimes?${new URLSearchParams({ center: ll(c.at), radius: "150", n: "12", language: "de" })}`,
    );
    const at = `lat=${c.at[1].toFixed(4)}&lon=${c.at[0].toFixed(4)}`;
    put("weather", "places", c.name, `/api/places/v1/forecast?${at}&sources=dwd,metno`);
    put("air quality", "places", c.name, `/api/places/v1/air?${at}`);
    const wide = [c.at[0] - 0.15, c.at[1] - 0.1, c.at[0] + 0.15, c.at[1] + 0.1].map((x) =>
      x.toFixed(4),
    );
    // Reports match questions by id. Do not compare these with the old, smaller replies.
    const current = `${c.name} (v2)`;
    put(
      "charging",
      "places",
      current,
      `/api/places/v1/charging?bbox=${wide}&sources=${SOURCES_PARAM}`,
    );
    put(
      "fuel prices",
      "places",
      current,
      `/api/places/v1/fuel?bbox=${wide}&credits=1&currencies=1`,
    );
    put(
      "traffic reports",
      "traffic",
      c.name,
      `/api/traffic/v1/events?bbox=${wide}&zoom=11&brief=1`,
    );
    const flow = `bbox=${wide}&zoom=11`;
    put("traffic, roads", "traffic", c.name, `/api/traffic/v1/flow/shapes?${flow}&format=polyline`);
    put("traffic, speeds", "traffic", c.name, `/api/traffic/v1/flow/speeds?${flow}`);
  }
  for (const [kind, countries, mode, names] of rows(TRIPS)) {
    if (!here(countries)) continue;
    const places = names.split(",").map(city);
    const id = names.replaceAll(",", "–");
    const [from, to = near(from as LngLat, 0.045, 0.025)] = places as [LngLat, LngLat?];
    if (mode === "transit") out.push(trip(`${kind}: ${id}`, kind, from, to, time));
    else put(kind, "route", id, "/api/route/route", { body: drive(places, mode) });
  }
  // parts of the archives a map loads: their first bytes, then pieces of a tile's size
  for (const file of ["basemap", "terrain", "shields", "overlays"])
    for (let i = 0; i < 6; i++) {
      const from = i * 15_000_011;
      put("map tile", "tiles", `${file} ${i}`, `/tiles/${file}.pmtiles`, {
        headers: { range: `bytes=${from}-${from + 40_000}` },
      });
    }
  return out;
}
