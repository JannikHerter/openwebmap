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
    if (address) loc.address = address;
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
  const out: ChargeLocation[] = [];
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
    const operator = row[1]?.trim();
    if (operator) loc.operator = operator;
    const name = row[17]?.trim() || row[2]?.trim();
    if (name && name !== operator) loc.name = name;
    const address = [street, place].filter(Boolean).join(", ");
    if (address) loc.address = address;
    out.push(loc);
  }
  return out;
}
