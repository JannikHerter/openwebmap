import type { ChargeConnectors, ChargeLocation, PlugType } from "@openwebmap/shared";
import { KeyIndex, Texts } from "./packed.ts";

/**
 * Parsers for live EV charging feeds (pure; fixtures in test/fixtures):
 * - NDW DOT-NL GeoJSON snapshot (NL national access point under AFIR, CC0)
 * - Chargy KML (LU national network, data.public.lu, CC0)
 * Feed texts are untrusted: we keep names/addresses as plain strings (the app renders them
 * as text) and take only numbers and known codes from descriptions.
 */

/**
 * A location as the parsers hand it to the store. `evseIds`: charge point ids
 * (normalised, comma-separated), so a duplicate listing in another feed can be left
 * out. Internal: the store doesn't send it.
 */
export type FeedLocation = ChargeLocation & { evseIds?: string };

/** EVSE id without `*` and spaces, upper case (DE*EBW*E914081*1 → DEEBWE9140811). */
export const evseKey = (id: string) => id.replace(/[*\s]/g, "").toUpperCase();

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
    const loc = parseDotNlFeature(f, i);
    if (loc) out.push(loc);
  }
  return out;
}

/** Takes a parser's locations, one by one. */
export type OnLocation = (loc: FeedLocation) => void;

/** A parser fed with a file's bytes piece by piece. */
export interface PieceParser {
  push(chunk: Uint8Array): void;
  end(): void;
}

/**
 * `parseDotNl(JSON.parse(text))` for the unpacked file as it is read or downloaded, without the
 * whole document in memory at once: each feature is parsed and handed out on its own (the 37 MB
 * string and its full object tree took ~200 MB every five minutes).
 */
export class DotNlParser implements PieceParser {
  private i = 0;
  private readonly features: JsonArrayItems;

  constructor(onLocation: OnLocation) {
    this.features = new JsonArrayItems("features", (text) => {
      const loc = parseDotNlFeature(JSON.parse(text) as DotNlFeature, this.i++);
      if (loc) onLocation(loc);
    });
  }

  push(chunk: Uint8Array): void {
    this.features.push(chunk);
  }

  end(): void {
    this.features.end();
  }
}

/** One feature of the DOT-NL file (`i`: its index, for the id of features without one). */
export function parseDotNlFeature(f: DotNlFeature, i: number): ChargeLocation | undefined {
  const c = f.geometry?.coordinates;
  const p = f.properties;
  if (f.geometry?.type !== "Point" || !c || !p || !Number.isFinite(c[0]) || !Number.isFinite(c[1]))
    return undefined;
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
  if (!connectors.length) return undefined;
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
  return loc;
}

/**
 * Calls `onItem` with the JSON text of each item of one array in a JSON document that comes in
 * pieces: the array under `key` in the top-level object (GeoJSON's "features"). Only strings
 * and nesting are tracked on the bytes (strings are skipped with indexOf); each item is decoded
 * and handed out on its own, so the document is never one string or one object tree. Throws on
 * a document that ends early or has text after it.
 */
export class JsonArrayItems {
  private readonly key: Buffer;
  private readonly onItem: (text: string) => void;
  private depth = 0;
  private lastKey = false; // the string just read at depth 1 is `key`
  private phase = 0; // 0 outside, 2 after `"key":`, 3 in the array
  private started = false;
  /** The end of the last piece that is still needed: an unfinished item or string. */
  private rest: Buffer = Buffer.alloc(0);
  /** Where in `rest` the item starts (-1: none) and where reading goes on. */
  private itemStart = -1;
  private next = 0;

  constructor(key: string, onItem: (text: string) => void) {
    this.key = Buffer.from(key);
    this.onItem = onItem;
  }

  push(chunk: Uint8Array): void {
    const piece = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const buf = this.rest.length ? Buffer.concat([this.rest, piece]) : piece;
    const n = buf.length;
    // the state in locals while scanning (this is ~37 million bytes for the Dutch file)
    let { depth, lastKey, phase, started, itemStart } = this;
    const flush = (end: number) => {
      this.onItem(buf.toString("utf8", itemStart, end));
      itemStart = -1;
    };
    let i = this.next;
    scan: for (; i < n; i++) {
      const c = buf[i] as number;
      if (c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09) continue;
      if (started && depth === 0) throw new Error("JSON: text after the document");
      if (phase === 3 && depth === 2 && itemStart < 0 && c !== 0x2c && c !== 0x5d) itemStart = i;
      if (c === 0x22) {
        // to the closing quote: one not preceded by an odd number of backslashes
        let end = i;
        for (;;) {
          end = buf.indexOf(0x22, end + 1);
          if (end < 0) break scan; // it goes on in the next piece: read again from its start
          let k = end - 1;
          while (buf[k] === 0x5c) k--;
          if ((end - 1 - k) % 2 === 0) break;
        }
        if (depth === 1 && phase !== 3)
          lastKey =
            end - i - 1 === this.key.length &&
            buf.compare(this.key, 0, this.key.length, i + 1, end) === 0;
        i = end;
      } else if (c === 0x7b || c === 0x5b) {
        if (depth === 1 && phase === 2) phase = c === 0x5b ? 3 : 0;
        depth++;
        started = true;
      } else if (c === 0x7d || c === 0x5d) {
        depth--;
        if (depth < 0) throw new Error("JSON: unbalanced brackets");
        if (phase === 3 && depth === 2 && itemStart >= 0) flush(i + 1);
        else if (phase === 3 && depth === 1) {
          // the array closes (an item without brackets, e.g. a number, ends here)
          if (itemStart >= 0) flush(i);
          phase = 0;
        }
      } else if (c === 0x3a) {
        if (depth === 1 && lastKey) phase = 2;
        lastKey = false;
      } else if (c === 0x2c) {
        if (phase === 3 && depth === 2 && itemStart >= 0) flush(i);
        if (depth === 1 && phase === 2) phase = 0;
        lastKey = false;
      } else if (depth === 1 && phase === 2) {
        phase = 0; // a value that isn't an array (null, a number): not the list we want
      }
    }
    const from = itemStart >= 0 ? itemStart : i;
    // a copy, so that a small rest doesn't keep the whole piece
    this.rest = Buffer.from(buf.subarray(from));
    this.next = i - from;
    this.itemStart = itemStart >= 0 ? 0 : -1;
    this.depth = depth;
    this.lastKey = lastKey;
    this.phase = phase;
    this.started = started;
  }

  end(): void {
    if (!this.started || this.depth !== 0 || this.rest.length)
      throw new Error("JSON: incomplete document");
  }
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
export function csvRows(text: string, sep = ";"): string[][] {
  const rows: string[][] = [];
  const csv = new CsvRows((row) => rows.push(row), sep);
  csv.push(text);
  csv.end();
  return rows;
}

/** `csvRows` for text that comes in pieces: each row goes to `onRow` as soon as it is complete. */
export class CsvRows {
  private readonly onRow: (row: string[]) => void;
  private readonly sep: string;
  private row: string[] = [];
  private field = "";
  private quoted = false;
  /** A quote ended the last piece inside a quoted field: `""` or the field's end? */
  private quoteAtEnd = false;
  /** A row ended with "\r" at the end of the last piece: skip a "\n" that follows. */
  private crAtEnd = false;

  constructor(onRow: (row: string[]) => void, sep = ";") {
    this.onRow = onRow;
    this.sep = sep;
  }

  push(text: string): void {
    let i = 0;
    if (this.crAtEnd && text.length) {
      this.crAtEnd = false;
      if (text[0] === "\n") i = 1;
    }
    if (this.quoteAtEnd && i < text.length) {
      this.quoteAtEnd = false;
      if (text[i] === '"') {
        this.field += '"';
        i++;
      } else this.quoted = false;
    }
    // the state in locals while scanning (this is ~60 million characters for the register)
    const sep = this.sep;
    let row = this.row;
    let field = this.field;
    let quoted = this.quoted;
    // plain characters are taken as one piece up to the next one that means something
    let plain = i;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quoted ? ch !== '"' : ch !== sep && ch !== '"' && ch !== "\n" && ch !== "\r") continue;
      if (i > plain) field += text.slice(plain, i);
      if (quoted) {
        if (i + 1 === text.length) this.quoteAtEnd = true;
        else if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else if (ch === '"') quoted = true;
      else {
        row.push(field);
        field = "";
        if (ch !== sep) {
          if (ch === "\r") {
            if (i + 1 === text.length) this.crAtEnd = true;
            else if (text[i + 1] === "\n") i++;
          }
          this.onRow(row);
          row = [];
        }
      }
      plain = i + 1;
    }
    if (plain < text.length) field += text.slice(plain);
    this.row = row;
    this.field = field;
    this.quoted = quoted;
  }

  end(): void {
    if (this.quoteAtEnd) {
      this.quoteAtEnd = false;
      this.quoted = false;
    }
    this.crAtEnd = false;
    if (this.field || this.row.length) {
      this.row.push(this.field);
      this.onRow(this.row);
    }
    this.row = [];
    this.field = "";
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
export function parseBnetza(file: string | Uint8Array): FeedLocation[] {
  const out: FeedLocation[] = [];
  const parser = new BnetzaParser((loc) => out.push(loc));
  parser.push(file);
  parser.end();
  return out;
}

/**
 * `parseBnetza` for the register as it is read or downloaded (~60 MB): rows are
 * parsed as they come, the whole text is never one string. The locations come at the end: which
 * rows count and which are one site shows only then. Until then the ~95,000 rows are JSON
 * outside the heap (as objects they took it to 150 MB), next to the little that decides.
 */
export class BnetzaParser implements PieceParser {
  private readonly onLocation: OnLocation;
  private readonly rows = new Texts();
  private readonly outlines: Outline[] = [];
  private readonly csv = new CsvRows((row) => {
    const parsed = bnetzaRow(row);
    if (!parsed) return;
    const { postcode, ...loc } = parsed;
    this.rows.push(JSON.stringify(loc));
    // Outside urban districts several villages can share both a postcode and a street name.
    const city = /^(Kreisfreie Stadt|Stadtkreis) /.test(row[13] ?? "");
    const houseNumber = city ? Number.parseInt(row[9] ?? "", 10) : 0;
    const street = row[8]?.trim();
    this.outlines.push({
      row: this.outlines.length,
      lngLat: loc.lngLat,
      ...(loc.address ? { address: detached(loc.address) } : {}),
      ...(postcode ? { postcode: detached(postcode) } : {}),
      ...(street && houseNumber > 0
        ? {
            cityStreet: detached(
              street
                .toLowerCase()
                .replace(/\s+/g, "")
                .replace(/str\.?$/, "straße"),
            ),
            houseNumber,
          }
        : {}),
    });
  });
  private readonly prefix: number[] = [];
  private decoder?: TextDecoder;

  constructor(onLocation: OnLocation) {
    this.onLocation = onLocation;
  }

  /** Text, or the file's bytes. */
  push(chunk: string | Uint8Array): void {
    if (typeof chunk === "string") {
      this.csv.push(chunk);
      return;
    }
    if (!this.decoder) {
      // The December 2026 register starts with a UTF-8 BOM, which can span chunks.
      // Older files use Windows-1252 (0x96 is "–" only with stream: true on Node 25).
      const take = Math.min(3 - this.prefix.length, chunk.length);
      this.prefix.push(...chunk.subarray(0, take));
      if (this.prefix.length < 3) return;
      const [a, b, c] = this.prefix;
      const utf8 = a === 0xef && b === 0xbb && c === 0xbf;
      this.decoder = new TextDecoder(utf8 ? "utf-8" : "windows-1252");
      this.csv.push(this.decoder.decode(Uint8Array.from(this.prefix), { stream: true }));
      chunk = chunk.subarray(take);
    }
    this.csv.push(this.decoder.decode(chunk, { stream: true }));
  }

  end(): void {
    const rest = this.decoder?.decode();
    if (rest) this.csv.push(rest);
    this.csv.end();
    const kept = dropMisplaced(this.outlines);
    // the rows of a possible site, each naming the next one
    const keys = new Texts();
    for (const { row } of kept) keys.push(siteKey(this.row(row)));
    const last = new KeyIndex(kept.length, (i) => keys.get(i));
    const next = new Uint32Array(kept.length);
    const isFirst = new Uint8Array(kept.length);
    kept.forEach((_, i) => {
      const before = last.get(keys.get(i));
      if (before === undefined) isFirst[i] = 1;
      else next[before] = i;
      last.set(keys.get(i), i);
    });
    // the sites come in the order of their first rows
    const merged = new Map<number, FeedLocation>();
    kept.forEach((_, first) => {
      if (isFirst[first]) {
        const same: Array<FeedLocation & { i: number }> = [];
        let i = first;
        do {
          same.push({ ...this.row((kept[i] as Outline).row), i });
          i = next[i] as number;
        } while (i);
        for (const { i: at, ...site } of mergeSameSite(same)) merged.set(at, site);
      }
      const site = merged.get(first);
      if (!site) return;
      merged.delete(first);
      this.onLocation(site);
    });
  }

  private row(i: number): FeedLocation {
    return JSON.parse(this.rows.get(i)) as FeedLocation;
  }
}

/** What decides whether a register row counts. */
interface Outline {
  row: number;
  lngLat: [number, number];
  address?: string;
  postcode?: string;
  cityStreet?: string;
  houseNumber?: number;
}

/** A copy of a string cut out of a bigger one, which it would keep in memory. */
const detached = (text: string) => Buffer.from(text).toString();

function bnetzaRow(row: string[]): (FeedLocation & { postcode?: string }) | undefined {
  const id = row[0]?.trim();
  if (!id || !/^\d+$/.test(id) || row[3] !== "In Betrieb") return undefined;
  const lat = Number((row[15] ?? "").replace(",", "."));
  const lon = Number((row[16] ?? "").replace(",", "."));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !lat || !lon) return undefined;
  const groups = new Map<string, ChargeConnectors>();
  const evseIds: string[] = [];
  let points = 0;
  for (let k = 0; k < 6; k++) {
    const types = row[23 + 4 * k];
    if (!types) continue;
    points++;
    const evse = evseKey(row[25 + 4 * k] ?? "");
    if (evse.length >= 6) evseIds.push(evse);
    const kw = Number((row[24 + 4 * k] ?? "").replace(",", ".")) || 0;
    // a point with "Typ 2 socket; Schuko" is one point: count its best plug
    const plug = types.split(";").map(bnetzaPlug).find(Boolean);
    if (!plug) continue;
    const key = `${plug.plug}:${kw}`;
    const entry = groups.get(key) ?? { ...plug, powerKw: kw, total: 0 };
    entry.total += 1;
    groups.set(key, entry);
  }
  if (!groups.size) return undefined;
  const street = [row[8], row[9]].filter(Boolean).join(" ");
  const place = [row[11], row[12]].filter(Boolean).join(" ");
  const loc: FeedLocation = {
    id: `bnetza:${id}`,
    lngLat: [lon, lat],
    connectors: [...groups.values()],
    source: "bnetza",
  };
  // only when every point has one: a part of the ids doesn't say the feed has the whole site
  if (evseIds.length && evseIds.length === points) loc.evseIds = evseIds.join(",");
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
  return postcode ? { ...loc, postcode } : loc;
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
export function dropStacked<T extends Pick<ChargeLocation, "lngLat" | "address">>(list: T[]): T[] {
  const streets = new Map<string, Set<string>>();
  const key = (l: T) => `${l.lngLat[0].toFixed(4)},${l.lngLat[1].toFixed(4)}`;
  for (const l of list) {
    const k = key(l);
    const set = streets.get(k) ?? new Set();
    set.add(streetOf(l.address));
    streets.set(k, set);
  }
  return list.filter((l) => (streets.get(key(l))?.size ?? 0) < 3);
}

/** Rows with another operator or address are never one site. */
const siteKey = (l: ChargeLocation) =>
  `${l.operator ?? ""}|${(l.address ?? "").toLowerCase().replace(/\s+/g, " ")}`;

/**
 * The register has a row per charging device: "Wallbox 1" … "Wallbox 7" of one car park are
 * one place to charge. Rows of the same operator at the same address (within 50 m) become
 * one location with all their points.
 */
export function mergeSameSite<T extends FeedLocation>(list: T[]): T[] {
  const sites = new Map<string, T[]>();
  const out: T[] = [];
  for (const l of list) {
    const k = siteKey(l);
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
    // the merged site's ids cover it only when both rows' ids covered them
    if (near.evseIds && l.evseIds) near.evseIds = `${near.evseIds},${l.evseIds}`;
    else delete near.evseIds;
    // "Wallbox 1", "Wallbox 3" name devices, not the site: keep a name only if all agree
    if (near.name !== l.name) delete near.name;
  }
  return out;
}

/** Words that mark a business, an authority or an association rather than a person. */
const ORGANISATION =
  /\b(gmbh|mbh|oyj?|uab|sas|sarl|ag|kg|ohg|se|ug|gbr|e\.?\s?v|eg|ltd|b\.?v|inc|co|stadt|gemeinde|kreis|amt|verband|werke?|energie|strom|netz|service|tankstelle|hotel|pension|gasthof|autohaus|gruppe|group|holding|genossenschaft|stiftung|kirche|klinik|schule|bank|sparkasse|markt|zentrum|center)\b|&|\d/i;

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

/** Remove postcode outliers, then stacked pins, then conflicting city addresses, in that order. */
export function dropMisplaced<T extends Omit<Outline, "row">>(
  list: T[],
): Array<Omit<T, "postcode">> {
  const byCode = new Map<string, T[]>();
  for (const loc of list) {
    if (!loc.postcode) continue;
    const group = byCode.get(loc.postcode);
    if (group) group.push(loc);
    else byCode.set(loc.postcode, [loc]);
  }
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const bad = new Set<T>();
  const conflicts = new Set<T>();
  for (const group of byCode.values()) {
    if (group.length < 5) continue;
    const lon = median(group.map((l) => l.lngLat[0]));
    const lat = median(group.map((l) => l.lngLat[1]));
    const kx = Math.cos((lat * Math.PI) / 180);
    const dist = (l: T) => Math.hypot((l.lngLat[0] - lon) * kx, l.lngLat[1] - lat) * 111_320;
    // A city-centre fallback can be well inside 15 km. Require the same house number
    // (49 also matches 49-49d) and two others on that street near the postcode median.
    const streets = new Map<string, Set<number>>();
    for (const l of group) {
      const d = dist(l);
      if (d > MISPLACED_M) bad.add(l);
      if (d > 2_000 || !l.cityStreet || !l.houseNumber) continue;
      const numbers = streets.get(l.cityStreet) ?? new Set<number>();
      numbers.add(l.houseNumber);
      streets.set(l.cityStreet, numbers);
    }
    for (const l of group) {
      if (!l.cityStreet || !l.houseNumber) continue;
      const numbers = streets.get(l.cityStreet);
      if (numbers && numbers.size >= 3 && numbers.has(l.houseNumber) && dist(l) > 5_000)
        conflicts.add(l);
    }
  }
  // Removing a conflicting street first could bring back the other pins on a stacked coordinate.
  return dropStacked(list.filter((l) => !bad.has(l)))
    .filter((l) => !conflicts.has(l))
    .map(({ postcode: _postcode, ...loc }) => loc);
}
