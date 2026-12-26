import type { ChargeConnectors, ChargeLocation, ChargePrice, PlugType } from "@openwebmap/shared";
import { countryAt } from "@openwebmap/shared/countries";
import { detailsOf, mergeDetails, type SiteDetails } from "./details.ts";
import type { OcpdbSite } from "./ocpdb.ts";
import { OcpdbSites } from "./ocpdb-sites.ts";
import { looksLikePerson } from "./parse.ts";

/** AC goes to 43 kW (three phases, 63 A); operators write 43.47 and 44.16 for it too. */
export const MAX_AC_KW = 45;

/** One way to charge at a charge point. */
export interface Plug {
  plug: PlugType;
  powerKw: number;
  dc: boolean;
  price?: ChargePrice;
}

/** A charge point: one car at a time, whatever plugs it has. */
export interface Point {
  /** What its live state is found by. */
  id: string;
  plugs: Plug[];
}

/** A location of a feed with its charge points. */
export interface Station extends SiteDetails {
  /** Whose it is: only stations of one owner become one site. */
  owner: string;
  lngLat: [number, number];
  name?: string;
  operator?: string;
  address?: string;
  points: Point[];
}

export type OnStation = (station: Station) => void;

export const clean = (v: unknown, max = 200) =>
  typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : undefined;

/**
 * A copy of a string. V8 makes a field cut out of a file's text a reference into it: the ids and
 * names kept until the end of the French file held 80 MB of its text.
 */
const own = (text: string) => Buffer.from(text).toString();

/** Stations of one owner this close to a site's first one belong to that site. */
const SITE_RADIUS_M = 25;
/** ~110 m north-south and at least 38 m east-west up to 70° N: neighbours are in the 3 × 3 cells. */
const CELL = 0.001;
/** Piers and simplified borders: a position this far (~1.5 km) outside its country is still in it. */
const BORDER = 0.015;

/**
 * Whether a position is in a country (ISO code), or just outside its border as we have it.
 * Pure, unit-tested.
 */
export function isIn(country: string, [lon, lat]: readonly [number, number]): boolean {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  if (countryAt([lon, lat]) === country) return true;
  for (const x of [-BORDER, 0, BORDER])
    for (const y of [-BORDER, 0, BORDER])
      if (countryAt([lon + x, lat + y]) === country) return true;
  return false;
}

/**
 * Puts a feed's stations together into sites with their charge points. Operators give the chargers
 * of one car park as stations of their own, some metres apart: a card would show only one of them.
 * Positions outside the countries are errors of the feed (or places we don't show): swapped back when
 * latitude and longitude changed places, else left out.
 */
export class SiteCollector {
  /** Stations left out because of their position. */
  misplaced = 0;
  private readonly source: ChargeLocation["source"];
  private readonly countries: readonly string[];
  private readonly sites: OcpdbSite[] = [];
  private readonly grid = new Map<string, Array<{ owner: string; site: OcpdbSite }>>();

  constructor(source: ChargeLocation["source"], ...countries: string[]) {
    this.source = source;
    this.countries = countries;
  }

  add(station: Station): void {
    if (!station.points.some((p) => p.plugs.length)) return;
    const site = this.siteAt(station);
    if (!site) return;
    // the site's first station came with its own
    if (site.evses.length) mergeDetails(site.loc, station);
    else Object.assign(site.loc, detailsOf(station));
    const { connectors } = site.loc;
    for (const { id, plugs } of station.points) {
      // (France lists two twice)
      if (site.evses.some((e) => e.id === id)) continue;
      // a household socket next to a standard plug is no extra place to charge
      const standard = plugs.filter((p) => p.plug !== "other");
      const groups: number[] = [];
      for (const p of standard.length ? standard : plugs) {
        let i = connectors.findIndex((c) => sameKind(c, p));
        if (i < 0) i = connectors.push({ ...p, total: 0 }) - 1;
        // two identical sockets on one charge point charge one car: they count once
        if (groups.includes(i)) continue;
        (connectors[i] as ChargeConnectors).total++;
        groups.push(i);
      }
      if (groups.length) site.evses.push({ id: own(id), groups });
    }
  }

  private siteAt(station: Station): OcpdbSite | undefined {
    const owner = own(station.owner);
    let [lon, lat] = station.lngLat;
    let near = this.near(owner, lon, lat);
    if (near) return near;
    if (!this.covers([lon, lat])) {
      if (!this.covers([lat, lon])) {
        this.misplaced++;
        return undefined;
      }
      [lon, lat] = [lat, lon];
      near = this.near(owner, lon, lat);
      if (near) return near;
    }
    const loc: ChargeLocation = {
      id: `${this.source}:${owner}@${lon.toFixed(5)},${lat.toFixed(5)}`,
      lngLat: [lon, lat],
      connectors: [],
      source: this.source,
    };
    const { operator, name, address } = station;
    if (operator) loc.operator = own(operator);
    // a name that only repeats the operator or the address says nothing new
    const street = address?.split(",")[0]?.toLowerCase();
    if (name && name !== operator && !(street && name.toLowerCase().includes(street)))
      loc.name = own(name);
    if (address) loc.address = own(address);
    const site: OcpdbSite = { loc, evses: [] };
    this.sites.push(site);
    const key = `${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`;
    const there = this.grid.get(key);
    if (there) there.push({ owner, site });
    else this.grid.set(key, [{ owner, site }]);
    return site;
  }

  private covers(position: [number, number]): boolean {
    return this.countries.some((country) => isIn(country, position));
  }

  private near(owner: string, lon: number, lat: number): OcpdbSite | undefined {
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++)
        for (const other of this.grid.get(`${x}:${y}`) ?? []) {
          const [a, b] = other.site.loc.lngLat;
          if (
            other.owner === owner &&
            Math.hypot((a - lon) * kx, (b - lat) * 110_574) <= SITE_RADIUS_M
          )
            return other.site;
        }
    return undefined;
  }

  /** The sites, packed. Of a charge point that is listed twice, the first one has the state. */
  finish(): OcpdbSites {
    // a private person who runs a charger isn't named; "Electrip Hellas" looks like one, but has 88
    const count = new Map<string, number>();
    for (const { loc } of this.sites)
      if (loc.operator) count.set(loc.operator, (count.get(loc.operator) ?? 0) + 1);
    const packed = new OcpdbSites();
    for (const site of this.sites) {
      const { operator } = site.loc;
      if (operator && (count.get(operator) ?? 0) <= 2 && looksLikePerson(operator))
        delete site.loc.operator;
      if (site.evses.length) packed.addSite(site);
    }
    packed.settle(Uint32Array.from({ length: packed.added }, (_, i) => i));
    return packed;
  }
}

function sameKind(c: ChargeConnectors, p: Plug): boolean {
  return (
    c.plug === p.plug &&
    c.powerKw === p.powerKw &&
    c.dc === p.dc &&
    c.price?.currency === p.price?.currency &&
    c.price?.kWh === p.price?.kWh &&
    c.price?.kWhMax === p.price?.kWhMax &&
    c.price?.minute === p.price?.minute &&
    c.price?.session === p.price?.session
  );
}
