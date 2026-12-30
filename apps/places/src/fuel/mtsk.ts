import type { FuelPrices, FuelStation } from "@openwebmap/shared";

/**
 * Germany's Markttransparenzstelle für Kraftstoffe (MTS-K, Bundeskartellamt): every station
 * reports its E5, E10 and diesel prices. Approved consumer information services fetch them
 * from the Mobilithek ("Client Pull", SOAP or HTTPS) as two offers: master data
 * (PetrolStationPublication) and prices (FuelPricePublication), XML of the MTS-K data model
 * 01-01-00 inside Mobilithek's container format (hex → BASE64 → GZIP per document).
 *
 * These parsers read the unpacked XML documents. Fetching and unpacking the container needs
 * the approval and Mobilithek credentials (docs/data-sources/fuel.md#germany-mts-k): until then
 * the store reads a hand-written example in the same structure.
 *
 * Duties as a consumer information service (§ 7 MTSKraftV) that this code keeps: prices are
 * passed on unchanged, each with its station's master data, and the source stays marked.
 */

export interface MtskStation {
  id: string;
  name: string;
  brand?: string;
  address?: string;
  lngLat: [number, number];
}

export interface MtskPrices {
  id: string;
  prices: FuelPrices;
  /** The newest dateOfPrice (optional in the model: "bis auf Weiteres freigestellt"). */
  updated?: string;
}

function xmlText(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** The text of the first <tag>…</tag> in `body` (namespace prefixes allowed). */
function tag(body: string, name: string): string | undefined {
  const m = new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(
    body,
  );
  const text = m?.[1] !== undefined ? xmlText(m[1]) : "";
  return text || undefined;
}

function elements(xml: string, name: string): Array<{ attrs: string; body: string }> {
  const out: Array<{ attrs: string; body: string }> = [];
  const re = new RegExp(`<(?:\\w+:)?${name}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`, "g");
  for (const m of xml.matchAll(re)) out.push({ attrs: m[1] ?? "", body: m[2] ?? "" });
  return out;
}

const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];

/** A PetrolStationPublication's stations (with a position; the others can't be shown). */
export function parsePetrolStations(xml: string): MtskStation[] {
  const out: MtskStation[] = [];
  for (const { attrs, body } of elements(xml, "petrolStation")) {
    const id = attr(attrs, "id");
    const loc = tag(body, "petrolStationLocation") ?? "";
    const lat = Number(tag(loc, "latitude"));
    const lon = Number(tag(loc, "longitude"));
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const brand = tag(body, "petrolStationBrand");
    const name = tag(body, "petrolStationName") ?? brand ?? "Tankstelle";
    const street = [tag(body, "petrolStationStreet"), tag(body, "petrolStationHouseNumber")]
      .filter(Boolean)
      .join(" ");
    const place = [tag(body, "petrolStationPostcode"), tag(body, "petrolStationPlace")]
      .filter(Boolean)
      .join(" ");
    const address = [street, place].filter(Boolean).join(", ");
    out.push({
      id: id.toLowerCase(),
      name: name.slice(0, 120),
      ...(brand ? { brand: brand.slice(0, 60) } : {}),
      ...(address ? { address: address.slice(0, 160) } : {}),
      lngLat: [lon, lat],
    });
  }
  return out;
}

const PRICE_TAGS = [
  ["fuelPriceE5", "e5"],
  ["fuelPriceE10", "e10"],
  ["fuelPriceDiesel", "diesel"],
] as const;

/** A FuelPricePublication's prices per station (only the fuels a station reported). */
export function parseFuelPrices(xml: string): MtskPrices[] {
  const out: MtskPrices[] = [];
  for (const { body } of elements(xml, "petrolStationInformation")) {
    const ref = /<(?:\w+:)?petrolStationReference\b([^>]*)\/?>/.exec(body)?.[1] ?? "";
    const id = attr(ref, "id");
    if (!id) continue;
    const prices: FuelPrices = {};
    let updated: string | undefined;
    for (const [element, kind] of PRICE_TAGS) {
      const info = tag(body, element);
      if (!info) continue;
      const value = Number(tag(info, "price"));
      // a station that doesn't sell a fuel leaves it out; nonsense values aren't shown
      if (!Number.isFinite(value) || value <= 0.2 || value >= 5) continue;
      prices[kind] = value;
      const at = tag(info, "dateOfPrice");
      const ms = at ? Date.parse(at) : Number.NaN;
      if (Number.isFinite(ms) && (!updated || ms > Date.parse(updated)))
        updated = new Date(ms).toISOString();
    }
    if (!Object.keys(prices).length) continue;
    out.push({ id: id.toLowerCase(), prices, ...(updated ? { updated } : {}) });
  }
  return out;
}

/** Prices joined to their stations' master data (prices of unknown stations are dropped). */
export function joinStations(
  stations: MtskStation[],
  prices: MtskPrices[],
  source: FuelStation["source"],
): FuelStation[] {
  const byId = new Map(stations.map((s) => [s.id, s]));
  const out: FuelStation[] = [];
  for (const p of prices) {
    const s = byId.get(p.id);
    if (!s) continue;
    out.push({
      id: `mtsk:${s.id}`,
      name: s.name,
      ...(s.brand ? { brand: s.brand } : {}),
      ...(s.address ? { address: s.address } : {}),
      lngLat: s.lngLat,
      prices: p.prices,
      ...(p.updated ? { updated: p.updated } : {}),
      source,
    });
  }
  return out;
}
