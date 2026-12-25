import { distanceLonLatM } from "@openwebmap/shared/geo";
import { isPlatform } from "./crawl/site.ts";
import { fold, nameWords } from "./extract/match.ts";
import type { Place } from "./facts.ts";

/** Places out of OSM (`osmium export`, with ids) and Overture (our geocoder's import). Pure. */

/** The OSM keys that say what a place is: a question's `find` is one of them with a value. */
export const KIND_KEYS = [
  "amenity",
  "shop",
  "leisure",
  "tourism",
  "sport",
  "historic",
  "natural",
  "healthcare",
  "office",
  "craft",
  "playground",
  "man_made",
  "railway",
  "place",
  "club",
  "emergency",
  // (whose place of worship it is: a mosque is no church)
  "religion",
  // (a lake is no river, a fortress no palace, a staffed recycling centre no container)
  "water",
  "castle_type",
  "recycling_type",
  // (a tower to go up, not a church's or a mobile network's)
  "tower:type",
  // ("rental=ski" of a shop, also written "ski:rental=yes")
  "rental",
  // of these only what ELSEWHERE has
  "waterway",
  "landuse",
  "highway",
  "aerialway",
] as const;

/** Street furniture that nobody asks for and that would be most of the table. */
const LEFT_OUT = new Set([
  "amenity=waste_basket",
  "amenity=hunting_stand",
  "amenity=grit_bin",
  "amenity=parking_space",
  "amenity=parking_entrance",
  "amenity=trolley_bay",
  "emergency=yes",
  "emergency=fire_hydrant",
  "historic=boundary_stone",
  "historic=bomb_crater",
  "natural=tree",
  "natural=tree_row",
  "natural=scrub",
]);

/** Keys with much that is no place to go to: only these of them. */
const ELSEWHERE: Record<string, RegExp> = {
  waterway: /^waterfall$/,
  landuse: /^(cemetery|winter_sports|recreation_ground|village_green)$/,
  highway: /^(services|rest_area|trailhead|bus_stop)$/,
  aerialway: /^(cable_car|gondola|mixed_lift|chair_lift|station)$/,
};

/** These say more about another tag, and nothing without it. */
const DETAIL: Record<string, (t: Record<string, string>) => boolean> = {
  religion: (t) => t.amenity === "place_of_worship",
  // (a shop for swimmers is no pool)
  sport: (t) => !t.shop,
  water: (t) => t.natural === "water",
  castle_type: (t) => t.historic === "castle",
  recycling_type: (t) => t.amenity === "recycling",
  "tower:type": (t) => t.man_made === "tower",
  rental: (t) => t.rental !== "yes" && t.rental !== "city_bike",
};
/** A tower to go up, where nobody said its type. */
const LOOKOUT =
  /aussichtsturm|lookout|observation tower|uitkijktoren|tour panoramique|rozhledna|razgledni|torre panoramica|udsigtstårn/i;
const BOATS = /^(boat|canoe|kayak|rowboat|pedalboat|motorboat|sailboat)$/;
/** An old tunnel is no cave, whatever it is tagged as. */
const DUG = /tunnel|stollen|bunker|štola|mijngang|\bmine\b/i;
/** Tagged as water, but nobody means them by "at the water". */
const NO_WATERS =
  /^(basin|fountain|wastewater|fish_pass|ditch|drain|reflecting_pool|lock|moat|cistern)$/;
/** A mapped water without a word about what it is. "See", "Lac d'Annecy", "Bodensee" */
const LAKE_NAME =
  /(^|\s)(lac|lake|lago|loch|étang|meer|jezero|weiher|teich)(\s|$)|(see|weiher|meer|jezero|søen|sø)$/iu;

/** "amenity=cafe" and the like, `;` lists taken apart. */
export function kindsOf(tags: Record<string, string>): string[] {
  const out: string[] = [];
  for (const key of KIND_KEYS) {
    if (tags[key] === undefined || DETAIL[key]?.(tags) === false) continue;
    for (const value of (tags[key] as string).split(";")) {
      const kind = `${key}=${value.trim()}`;
      if (ELSEWHERE[key]?.test(value.trim()) === false) continue;
      if (value.trim() && value !== "no" && !LEFT_OUT.has(kind)) out.push(kind);
    }
  }
  const drop = (kind: string) => {
    const i = out.indexOf(kind);
    if (i >= 0) out.splice(i, 1);
  };
  if (NO_WATERS.test(tags.water ?? "") || tags.amenity === "fountain") drop("natural=water");
  if (tags.man_made || DUG.test(tags.name ?? "")) drop("natural=cave_entrance");
  // an embassy in a castle: nobody gets in
  if (tags.office && !tags.tourism) drop("historic=castle");
  // a cash machine inside a bank, the ice-cream café, the restaurant's beer garden
  const t = tags;
  const also = (when: boolean, kind: string) => when && !out.includes(kind) && out.push(kind);
  if (out.length) {
    also(t.atm === "yes", "amenity=atm");
    also(/(^|;)\s*ice_cream\s*(;|$)/.test(t.cuisine ?? ""), "amenity=ice_cream");
    also(t.biergarten === "yes" || t.outdoor_seating === "biergarten", "amenity=biergarten");
    also(
      t.toilets === "yes" && /^(yes|public)$/.test(t["toilets:access"] ?? ""),
      "amenity=toilets",
    );
    also(t.bakery === "yes", "shop=bakery");
    also(t["service:bicycle:pump"] === "yes", "amenity=compressed_air");
    also(t["service:bicycle:rental"] === "yes", "amenity=bicycle_rental");
    const lookout = t.tourism === "viewpoint" || LOOKOUT.test(t.name ?? "");
    also(t.man_made === "tower" && !t["tower:type"] && lookout, "tower:type=observation");
    for (const key in t) {
      // "ski:rental=yes", "canoe_rental=yes"
      const what = t[key] === "yes" && /^([a-z_]+)[:_]rental$/.exec(key)?.[1];
      if (what) also(true, `rental=${what}`);
    }
    if (out.some((k) => k.startsWith("rental=") && BOATS.test(k.slice(7))))
      also(true, "rental=boat");
    const lake = /^(lake|reservoir|lagoon|oxbow|pond)$/.test(t.water ?? "");
    also(
      t.natural === "water" && (lake || (!t.water && LAKE_NAME.test(t.name ?? ""))),
      "water=lake",
    );
  }
  return out;
}

/** Who asks for one of these means one to use without buying something. */
const FOR_ALL =
  /^(playground|pitch|swimming_pool|picnic_table|toilets|shower|drinking_water|water_point|bbq|bench|shelter|parking|bicycle_parking)$/;
/** Not for everybody: a pool in a garden, a company's car park, a hotel's own playground. */
const closedOff = (t: Record<string, string>) =>
  /^(private|no|permit|residents|members|employees)$/.test(t.access ?? "") ||
  (t.access === "customers" && FOR_ALL.test(`${t.amenity ?? t.leisure ?? ""}`));

type Ring = Array<[number, number]>;
interface Feature {
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, string | number>;
}

/** Middle of the box around a geometry: these are small. */
function middle(geometry: Feature["geometry"]): [number, number] | undefined {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c: unknown) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number") {
      const [x, y] = c as unknown as Ring[number];
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    } else for (const x of c) walk(x);
  };
  walk(geometry.coordinates);
  return Number.isFinite(w) ? [(w + e) / 2, (s + n) / 2] : undefined;
}

/** So far apart are the points that stand for the edge of something big, and at most so many. */
export const EDGE_M = 100;
const MOST_EDGE = 600;
/** Smaller things are their middle. */
const BIG_M = 150;
const BIG =
  /^(natural=(water|beach|wood)|leisure=(park|nature_reserve|garden|golf_course|marina)|tourism=(zoo|theme_park)|landuse=.*)$/;

/** Nobody asks for what is beside one of these. */
const NO_EDGE = /^(man_made=(clearcut|cutline|pipeline)|place=.*)$/;

/** Where the street decides whether it is quiet (traffic-noise.ts). */
export const HEARS_IT =
  /^(leisure=(park|garden|nature_reserve|playground|picnic_table|dog_park|bathing_place|swimming_area)|natural=beach|amenity=(bench|biergarten|shelter)|tourism=(viewpoint|picnic_site|camp_site|caravan_site|hotel|hostel|guest_house|apartment|chalet|alpine_hut|wilderness_hut))$/;

/** Points along the outline of a lake or a park: "at the lake" isn't at its middle. */
function edgeOf(geometry: Feature["geometry"]): Ring | undefined {
  const lines: Ring[] = [];
  const walk = (c: unknown) => {
    if (!Array.isArray(c) || !Array.isArray(c[0])) return;
    if (typeof c[0][0] === "number") lines.push(c as Ring);
    else for (const x of c) walk(x);
  };
  walk(geometry.coordinates);
  const length = (line: Ring) =>
    line.slice(1).reduce((sum, [x, y], i) => {
      const [a, b] = line[i] as Ring[number];
      return sum + distanceLonLatM(a, b, x, y);
    }, 0);
  const whole = lines.reduce((sum, line) => sum + length(line), 0);
  if (whole < 2 * BIG_M) return undefined;
  const step = Math.max(EDGE_M, whole / MOST_EDGE);
  const out: Ring = [];
  for (const line of lines) {
    let left = 0;
    for (const [i, [x, y]] of line.slice(1).entries()) {
      const [a, b] = line[i] as Ring[number];
      const m = distanceLonLatM(a, b, x, y);
      for (; left < m; left += step) out.push([a + ((x - a) * left) / m, b + ((y - b) * left) / m]);
      left -= m;
    }
  }
  return out;
}

/** So far apart are the points inside of a big one, and so many fields are tried. */
const INNER_M = 200;
const MOST_FIELDS = 2500;
/** Points all over a park or a wood: a café in the middle of it is at the park, not far from it. */
function innerOf({ type, coordinates }: Feature["geometry"]): Ring {
  if (type !== "Polygon" && type !== "MultiPolygon") return [];
  const rings = (type === "Polygon" ? coordinates : (coordinates as Ring[][]).flat()) as Ring[];
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of rings.flat()) {
    [w, e] = [Math.min(w, x), Math.max(e, x)];
    [s, n] = [Math.min(s, y), Math.max(n, y)];
  }
  const [wide, high] = [distanceLonLatM(w, s, e, s), distanceLonLatM(w, s, w, n)];
  const step = Math.max(INNER_M, Math.sqrt((wide * high) / MOST_FIELDS));
  const [dx, dy] = [((e - w) * step) / wide, ((n - s) * step) / high];
  const out: Ring = [];
  for (let x = w + dx / 2; x < e; x += dx)
    for (let y = s + dy / 2; y < n; y += dy) {
      // (a hole is a ring in a ring)
      let inside = false;
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [ax, ay] = ring[i] as Ring[number];
          const [bx, by] = ring[j] as Ring[number];
          if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
        }
      if (inside) out.push([x, y]);
    }
  return out;
}

export function osmPlace(feature: Feature): Place | undefined {
  const { "@type": type, "@id": id, ...rest } = feature.properties;
  const tags = rest as Record<string, string>;
  if (!kindsOf(tags).length || closedOff(tags)) return undefined;
  const at = middle(feature.geometry);
  if (!at) return undefined;
  const edge = kindsOf(tags).every((k) => NO_EDGE.test(k)) ? undefined : edgeOf(feature.geometry);
  const inner =
    edge && kindsOf(tags).some((k) => BIG.test(k)) && tags.natural !== "water"
      ? innerOf(feature.geometry)
      : [];
  return {
    ...{ id: `${String(type)[0]}${id}`, lon: at[0], lat: at[1], tags },
    ...(edge ? { edge } : {}),
    ...(inner.length ? { inner } : {}),
  };
}

interface OverturePlace {
  osm_key: string;
  osm_value: string;
  name: Record<string, string>;
  address?: { street?: string; city?: string };
  postcode?: string;
  centroid: [number, number];
  extra?: Record<string, string>;
}

const SAUNA = /sauna|therm|banja|hammam|hamam|\bspa\b(?!.*(kosmetik|beauty|nail|hair))/i;

export function overturePlace(p: OverturePlace): Place | undefined {
  const name = p.name?.name;
  const id = p.extra?.["overture:id"];
  if (!name || !id) return undefined;
  // (most of its "saunas" are nail and hair salons)
  if (p.osm_value === "sauna" && !SAUNA.test(name)) return undefined;
  const { "overture:id": _, ...extra } = p.extra ?? {};
  // "Lautenberg 1", "12 Rue du Port"
  const road = p.address?.street ?? "";
  const m = /^(.*\D)\s+(\d+\s?[a-z]?)$/i.exec(road);
  return {
    id: `o${id}`,
    lon: p.centroid[0],
    lat: p.centroid[1],
    tags: {
      ...extra,
      [p.osm_key]: p.osm_value,
      name,
      ...(road ? { "addr:street": m?.[1] ?? road } : {}),
      ...(m?.[2] ? { "addr:housenumber": m[2] } : {}),
      ...(p.postcode ? { "addr:postcode": p.postcode } : {}),
      ...(p.address?.city ? { "addr:city": p.address.city } : {}),
    },
  };
}

export const websiteOf = (tags: Record<string, string>): string | undefined => {
  for (const key of ["website", "contact:website", "url", "website:menu"]) {
    const first = tags[key]?.split(";")[0]?.trim();
    if (!first) continue;
    try {
      const host = new URL(/^https?:/i.test(first) ? first : `https://${first}`).hostname;
      if (!isPlatform(host)) return first;
    } catch {
      // not an address
    }
  }
  return undefined;
};

const hostOf = (url: string | undefined) => {
  try {
    return (
      url && new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "")
    );
  } catch {
    return undefined;
  }
};
const phoneOf = (t: Record<string, string>) =>
  (t.phone ?? t["contact:phone"] ?? "").replace(/\D/g, "").slice(-7);

export interface BrandWords {
  /** Folded: "burger king". */
  words: string;
  name: string;
  find: string[];
}
/** What people call a chain: its brand or how its shops are named, if there are a few of them. */
export function brandsOf(places: Place[]): BrandWords[] {
  const by = new Map<string, { names: Map<string, number>; kinds: Map<string, number> }>();
  const count = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);
  for (const { tags } of places) {
    if (!tags.brand) continue;
    const kind = kindsOf(tags)[0];
    if (!kind) continue;
    const called = new Map([tags.brand, tags.name ?? ""].map((n) => [foldedWords(n), n]));
    // people say "Aldi" and "Netto"
    for (const [words, name] of [...called]) {
      const short = words.replace(BRAND_TAIL, "");
      if (short !== words && !called.has(short))
        called.set(short, name.split(/[^\p{L}\p{N}'’]+/u, short.split(" ").length).join(" "));
    }
    for (const [words, name] of called) {
      if (words.length < 2) continue;
      const b = by.get(words) ?? { names: new Map(), kinds: new Map() };
      by.set(words, b);
      count(b.names, name);
      count(b.kinds, kind);
    }
  }
  const out: BrandWords[] = [];
  for (const [words, { names, kinds }] of by) {
    const sorted = [...kinds].sort((a, b) => b[1] - a[1]);
    const most = sorted[0]?.[1] ?? 0;
    if (most < 3) continue;
    const [name] = [...names].sort((a, b) => b[1] - a[1])[0] as [string, number];
    // (a supermarket's bakery with its name is one, a single mistake isn't)
    out.push({
      words,
      name,
      find: sorted
        .filter(([, n]) => n >= most / 4)
        .slice(0, 4)
        .map(([k]) => k),
    });
  }
  return out;
}
const BRAND_TAIL =
  /(?<=\p{L}{3}) (sud|nord|city|markt|supermarkt|drogerie ?markt|marken discount|express|market|center|store)$/u;
export const foldedWords = (text: string) =>
  fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ");

/** Our own tag: at least two more places with that name and kind are close by. */
export const NAMESAKES = "owm:namesakes";
const NAMESAKES_M = 15_000;

/** Marks the shops of a local chain that no mapper gave a brand: "Bäckerei Staib", 21 times. */
export function markNamesakes(places: Place[]): void {
  const by = new Map<string, Place[]>();
  const whole = new Set<string>();
  for (const p of places) {
    const kind = kindsOf(p.tags)[0];
    if (!p.tags.name || !kind) continue;
    const words = foldedWords(p.tags.name).split(" ");
    whole.add(`${kind} ${words.join(" ")}`);
    // ("Bäckerei Staib am Markt" is one of the "Bäckerei Staib")
    for (let n = 1; n <= Math.min(5, words.length); n++) {
      const key = `${kind} ${words.slice(0, n).join(" ")}`;
      const same = by.get(key);
      if (same) same.push(p);
      else by.set(key, [p]);
    }
    if (words.length > 5) by.set(`${kind} ${words.join(" ")}`, [p]);
  }
  for (const [key, same] of by) {
    // (many a "Restaurant …" is no chain, but the shop that is only called "Staib" names one)
    const words = key.slice(key.indexOf(" ") + 1);
    if (!whole.has(key) || !nameWords(words).length) continue;
    if (same.length < 3) continue;
    same.sort((a, b) => a.lat - b.lat);
    for (const [i, p] of same.entries()) {
      let n = 0;
      // (sorted by latitude: the close ones are next to it; three are enough to know)
      for (const step of [-1, 1])
        for (let j = i + step; n < 2; j += step) {
          const q = same[j];
          if (!q || Math.abs(q.lat - p.lat) * 111_000 > NAMESAKES_M) break;
          if (distanceLonLatM(p.lon, p.lat, q.lon, q.lat) <= NAMESAKES_M) n++;
        }
      if (n >= 2) p.tags[NAMESAKES] = "yes";
    }
  }
}

const NO_FIRM = /^(highway|railway|aerialway|waterway|landuse|natural|water|place)=/;
/** Overture's places that OSM doesn't have: OSM's are checked by people and stay. */
export function notInOsm(overture: Place[], osm: Place[]): Place[] {
  const cell = (lon: number, lat: number) =>
    `${Math.floor(lon / 0.004)} ${Math.floor(lat / 0.003)}`;
  const grid = new Map<string, Place[]>();
  const put = (p: Place) => {
    const key = cell(p.lon, p.lat);
    grid.set(key, [...(grid.get(key) ?? []), p]);
  };
  const near = (p: Place) => {
    const out: Place[] = [];
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        out.push(...(grid.get(cell(p.lon + x * 0.004, p.lat + y * 0.003)) ?? []));
    return out;
  };
  const same = (a: Place, b: Place) => {
    const m = distanceLonLatM(a.lon, a.lat, b.lon, b.lat);
    if (m > 250) return false;
    const [x, y] = [a.tags.name ?? "", b.tags.name ?? ""];
    if (fold(x) === fold(y)) return true;
    const [phoneA, phoneB] = [phoneOf(a.tags), phoneOf(b.tags)];
    if (phoneA.length === 7 && phoneA === phoneB) return true;
    const host = hostOf(a.tags.website);
    if (m < 120 && host && host === hostOf(websiteOf(b.tags))) return true;
    const words = new Set(nameWords(x));
    const others = nameWords(y);
    const shared = others.filter((w) => words.has(w)).length;
    return m < 150 && shared > 0 && shared >= Math.min(words.size, others.length);
  };
  // (the bus stop "Hirsch" isn't the restaurant it is named after)
  for (const p of osm) if (p.tags.name && !kindsOf(p.tags).every((k) => NO_FIRM.test(k))) put(p);
  const out: Place[] = [];
  for (const p of overture) {
    if (near(p).some((q) => same(p, q))) continue;
    out.push(p);
    // (and none of its own twins)
    put(p);
  }
  return out;
}
