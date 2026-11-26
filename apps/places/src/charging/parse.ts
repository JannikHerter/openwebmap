import type { ChargeConnectors, ChargeLocation, PlugType } from "@openwebmap/shared";

/**
 * Parsers for live EV charging feeds (pure; fixtures in test/fixtures):
 * - NDW DOT-NL GeoJSON snapshot (NL national access point under AFIR, CC0)
 * - Chargy KML (LU national network, data.public.lu, CC0)
 * Feed texts are untrusted: we keep names/addresses as plain strings (the app renders them
 * as text) and take only numbers and known codes from descriptions.
 */

const OCPI_PLUGS: Record<string, PlugType> = {
  IEC_62196_T2: "type2",
  IEC_62196_T2_COMBO: "ccs",
  CHADEMO: "chademo",
  IEC_62196_T1: "type1",
  IEC_62196_T1_COMBO: "ccs",
};

const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

interface DotNlFeature {
  id?: string | number;
  geometry?: { type?: string; coordinates?: [number, number] };
  properties?: {
    cpo_id?: string;
    address?: string;
    operator_name?: string | null;
    owner_name?: string | null;
    last_updated?: string;
    availabilities?: Array<{
      total?: number;
      available?: number | null;
      power_max?: number;
      power_type?: string;
      connector_type?: string;
    }>;
  };
}

/**
 * Dutch order, "Jan Luijkenstraat 11": some operators send the house number first ("11 Jan
 * Luijkenstraat", English style). Pure, unit-tested.
 */
export function dutchAddress(address: string): string {
  const [street = "", ...rest] = address.split(",");
  // not "1e Helmersstraat" (Eerste …, a street name), nor one that ends in its number already
  const m = /^(\d+\s?[a-df-zA-DF-Z]?(?:-\d+[a-zA-Z]?)?)\s+(\D.*\D)$/.exec(street.trim());
  if (!m) return address;
  return [`${m[2]} ${m[1]}`, ...rest].join(",");
}

export function parseDotNl(fc: { features?: DotNlFeature[] }): ChargeLocation[] {
  const out: ChargeLocation[] = [];
  for (const [i, f] of (fc.features ?? []).entries()) {
    const c = f.geometry?.coordinates;
    const p = f.properties;
    if (
      f.geometry?.type !== "Point" ||
      !c ||
      !p ||
      !Number.isFinite(c[0]) ||
      !Number.isFinite(c[1])
    )
      continue;
    const connectors: ChargeConnectors[] = (p.availabilities ?? [])
      .filter((a) => (a.total ?? 0) > 0)
      .map((a) => {
        const dc = a.power_type === "DC";
        const conn: ChargeConnectors = {
          plug: OCPI_PLUGS[a.connector_type ?? ""] ?? "other",
          powerKw: Math.round((a.power_max ?? 0) / 100) / 10,
          dc,
          total: a.total ?? 0,
        };
        if (typeof a.available === "number")
          conn.available = Math.max(0, Math.min(conn.total, a.available));
        return conn;
      });
    if (!connectors.length) continue;
    const loc: ChargeLocation = {
      id: `ndw:${String(f.id ?? `${p.cpo_id ?? ""}-${i}`)}`,
      lngLat: [c[0], c[1]],
      connectors,
      source: "ndw",
    };
    const operator = clean(p.operator_name) ?? clean(p.owner_name);
    if (operator) loc.operator = operator;
    const address = clean(p.address);
    if (address) loc.address = dutchAddress(address);
    if (p.last_updated) loc.updated = p.last_updated;
    out.push(loc);
  }
  return out;
}

function xmlText(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Chargy connector states that mean "free to use now". */
const CHARGY_FREE = new Set(["AVAILABLE"]);

export function parseChargy(kml: string): ChargeLocation[] {
  const out: ChargeLocation[] = [];
  for (const m of kml.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)) {
    const body = m[1] ?? "";
    const coords = /<coordinates>([^<]+)<\/coordinates>/.exec(body)?.[1]?.split(",").map(Number);
    const lon = coords?.[0];
    const lat = coords?.[1];
    if (lon === undefined || lat === undefined || !Number.isFinite(lon) || !Number.isFinite(lat))
      continue;
    const devices = [
      ...body.matchAll(/<Data name="chargingdevice">[\s\S]*?<value>([\s\S]*?)<\/value>/g),
    ];
    // group connectors by power: Chargy has one plug standard per site description
    const byPower = new Map<number, ChargeConnectors>();
    for (const d of devices) {
      let device: {
        id?: number;
        connectors?: Array<{ maxchspeed?: number; description?: string }>;
      };
      try {
        device = JSON.parse(xmlText(d[1] ?? "")) as typeof device;
      } catch {
        continue;
      }
      for (const c of device.connectors ?? []) {
        const kw = Math.round((c.maxchspeed ?? 0) * 10) / 10;
        // Chargy calls its DC fast chargers "Type 2" too; ≥ 50 kW is DC (CCS) in practice
        const dc = kw >= 50;
        const entry = byPower.get(kw) ?? {
          plug: dc ? "ccs" : "type2",
          powerKw: kw,
          dc,
          total: 0,
          available: 0,
        };
        entry.total += 1;
        if (CHARGY_FREE.has(c.description ?? "")) entry.available = (entry.available ?? 0) + 1;
        byPower.set(kw, entry);
      }
    }
    if (!byPower.size) continue;
    const loc: ChargeLocation = {
      id: `chargy:${lon.toFixed(6)},${lat.toFixed(6)}`,
      lngLat: [lon, lat],
      connectors: [...byPower.values()].sort((a, b) => b.powerKw - a.powerKw),
      source: "chargy",
      operator: "Chargy",
    };
    const name = clean(xmlText(/<name>([\s\S]*?)<\/name>/.exec(body)?.[1] ?? ""));
    if (name) loc.name = name;
    const address = clean(xmlText(/<address>([\s\S]*?)<\/address>/.exec(body)?.[1] ?? ""));
    if (address) loc.address = address;
    out.push(loc);
  }
  return out;
}

/** One CSV record per row, `;`-separated with "quoted" fields (RFC 4180, as Excel writes it). */
export function* csvRows(text: string, sep = ";"): Generator<string[]> {
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      yield row;
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    yield row;
  }
}

function bnetzaPlug(text: string): { plug: ChargeConnectors["plug"]; dc: boolean } | undefined {
  if (/combo|ccs/i.test(text)) return { plug: "ccs", dc: true };
  if (/chademo/i.test(text)) return { plug: "chademo", dc: true };
  if (/typ 2/i.test(text)) return { plug: "type2", dc: false };
  if (/typ 1/i.test(text)) return { plug: "type1", dc: false };
  return undefined;
}

/**
 * The Bundesnetzagentur's charging register (Ladesäulenregister, CC BY 4.0): every public
 * charger in Germany whose operator completed the notification. Locations, plugs and power;
 * no live availability. Columns: 0 id, 1 operator, 8–12 address, 15/16 lat/lon (decimal
 * comma), then per charge point (up to 6) plug types, power, EVSE id, public key.
 */
export function parseBnetza(text: string): ChargeLocation[] {
  const out: Array<ChargeLocation & { postcode?: string }> = [];
  for (const row of csvRows(text)) {
    const id = row[0]?.trim();
    if (!id || !/^\d+$/.test(id) || row[3] !== "In Betrieb") continue;
    const lat = Number((row[15] ?? "").replace(",", "."));
    const lon = Number((row[16] ?? "").replace(",", "."));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !lat || !lon) continue;
    const groups = new Map<string, ChargeConnectors>();
    for (let k = 0; k < 6; k++) {
      const types = row[23 + 4 * k];
      if (!types) continue;
      const kw = Number((row[24 + 4 * k] ?? "").replace(",", ".")) || 0;
      // a point with "Typ 2 socket; Schuko" is one point: count its best plug
      const plug = types.split(";").map(bnetzaPlug).find(Boolean);
      if (!plug) continue;
      const key = `${plug.plug}:${kw}`;
      const entry = groups.get(key) ?? { ...plug, powerKw: kw, total: 0 };
      entry.total += 1;
      groups.set(key, entry);
    }
    if (!groups.size) continue;
    const street = [row[8], row[9]].filter(Boolean).join(" ");
    const place = [row[11], row[12]].filter(Boolean).join(" ");
    const loc: ChargeLocation = {
      id: `bnetza:${id}`,
      lngLat: [lon, lat],
      connectors: [...groups.values()],
      source: "bnetza",
    };
    // a private person running a charger is named in the register; we show the charger, not them
    const operator = row[1]?.replace(/\s+/g, " ").trim();
    const person = !!operator && looksLikePerson(operator);
    if (operator && !person) loc.operator = operator;
    const name = (row[17] || row[2])?.replace(/\s+/g, " ").trim();
    if (name && name !== operator && !(person && looksLikePerson(name)) && !looksLikeId(name))
      loc.name = name;
    const address = [street, place].filter(Boolean).join(", ");
    if (address) loc.address = address;
    const postcode = row[11]?.trim();
    out.push(postcode ? { ...loc, postcode } : loc);
  }
  return mergeSameSite(dropStacked(dropMisplaced(out)));
}

const streetOf = (address: string | undefined) =>
  (address ?? "")
    .split(",")[0]
    ?.replace(/\s*\d.*$/, "")
    .toLowerCase()
    .replace(/str\.?$/, "straße")
    .trim() ?? "";

/**
 * Many different streets on one coordinate: a city's centre point used for chargers whose
 * operator gave no position (Berlin: 13.4049, 52.52; 34 Olympiapark chargers on Munich's
 * Marienplatz). Those coordinates are left out.
 */
export function dropStacked(list: ChargeLocation[]): ChargeLocation[] {
  const streets = new Map<string, Set<string>>();
  const key = (l: ChargeLocation) => `${l.lngLat[0].toFixed(4)},${l.lngLat[1].toFixed(4)}`;
  for (const l of list) {
    const k = key(l);
    const set = streets.get(k) ?? new Set();
    set.add(streetOf(l.address));
    streets.set(k, set);
  }
  return list.filter((l) => (streets.get(key(l))?.size ?? 0) < 3);
}

/**
 * The register has a row per charging device: "Wallbox 1" … "Wallbox 7" of one car park are
 * one place to charge. Rows of the same operator at the same address (within 50 m) become
 * one location with all their points.
 */
export function mergeSameSite(list: ChargeLocation[]): ChargeLocation[] {
  const sites = new Map<string, ChargeLocation[]>();
  const out: ChargeLocation[] = [];
  for (const l of list) {
    const k = `${l.operator ?? ""}|${(l.address ?? "").toLowerCase().replace(/\s+/g, " ")}`;
    const candidates = sites.get(k) ?? [];
    const near = candidates.find(
      (c) =>
        Math.hypot(
          (c.lngLat[0] - l.lngLat[0]) * Math.cos((l.lngLat[1] * Math.PI) / 180),
          c.lngLat[1] - l.lngLat[1],
        ) *
          111_320 <
        50,
    );
    if (!near || !l.address) {
      const copy = { ...l, connectors: l.connectors.map((c) => ({ ...c })) };
      candidates.push(copy);
      sites.set(k, candidates);
      out.push(copy);
      continue;
    }
    for (const c of l.connectors) {
      const same = near.connectors.find(
        (x) => x.plug === c.plug && x.powerKw === c.powerKw && x.dc === c.dc,
      );
      if (same) same.total += c.total;
      else near.connectors.push({ ...c });
    }
    // "Wallbox 1", "Wallbox 3" name devices, not the site: keep a name only if all agree
    if (near.name !== l.name) delete near.name;
  }
  return out;
}

/** Words that mark a business, an authority or an association rather than a person. */
const ORGANISATION =
  /\b(gmbh|mbh|ag|kg|ohg|se|ug|gbr|e\.?\s?v|eg|ltd|b\.?v|inc|co|stadt|gemeinde|kreis|amt|verband|werke?|energie|strom|netz|service|tankstelle|hotel|pension|gasthof|autohaus|gruppe|group|holding|genossenschaft|stiftung|kirche|klinik|schule|bank|sparkasse|markt|zentrum|center)\b|&|\d/i;

/** "Thomas Decker", "Anna-Lena von Berg": two to four name words and nothing else. */
/**
 * An operator's internal id instead of a name ("REG-079", "McD_1835_1A", "CC_95_0002"):
 * shown as the operator's name instead. Pure, unit-tested.
 */
export function looksLikeId(text: string): boolean {
  if (/\s/.test(text) || !/\d/.test(text)) return false;
  return /[_-]/.test(text) || /^[A-Za-z]{0,5}\d/.test(text);
}

export function looksLikePerson(text: string): boolean {
  const t = text.trim();
  if (ORGANISATION.test(t)) return false;
  return /^\p{Lu}[\p{Ll}'-]+(?: (?:von|van|de|der|zu|vom) )?(?: ?\p{Lu}[\p{Ll}'-]+){1,3}$/u.test(t);
}

/**
 * Some register entries carry a wrong coordinate (a Böblingen address in the North Sea): each
 * postcode's chargers give its typical position, and entries more than 15 km from it are left
 * out (a German postcode area is rarely wider; chargers cluster, so a tighter rule based on
 * their spread dropped real rural sites).
 */
const MISPLACED_M = 15_000;

export function dropMisplaced(
  list: Array<ChargeLocation & { postcode?: string }>,
): ChargeLocation[] {
  const byCode = new Map<string, Array<ChargeLocation & { postcode?: string }>>();
  for (const loc of list)
    if (loc.postcode) byCode.set(loc.postcode, [...(byCode.get(loc.postcode) ?? []), loc]);
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const bad = new Set<ChargeLocation>();
  for (const group of byCode.values()) {
    if (group.length < 5) continue;
    const lon = median(group.map((l) => l.lngLat[0]));
    const lat = median(group.map((l) => l.lngLat[1]));
    const kx = Math.cos((lat * Math.PI) / 180);
    const dist = (l: ChargeLocation) =>
      Math.hypot((l.lngLat[0] - lon) * kx, l.lngLat[1] - lat) * 111_320;
    for (const l of group) if (dist(l) > MISPLACED_M) bad.add(l);
  }
  return list.filter((l) => !bad.has(l)).map(({ postcode: _postcode, ...loc }) => loc);
}
