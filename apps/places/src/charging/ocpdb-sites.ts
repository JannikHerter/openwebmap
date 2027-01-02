import type { OcpdbEvse, OcpdbSite, OcpdbState } from "./ocpdb.ts";
import { Column, KeyIndex, PackedLocations, Texts } from "./packed.ts";

/**
 * The OCPDB's sites with their charge points' states, packed: a poll changes a state in a typed
 * array, and a site's free counts and report time are put into its text when it is asked for.
 */

/** A charge point's state as a number: 0 none, else its place here + 1 (the order is free). */
const STATUSES = ["AVAILABLE", "CHARGING", "BLOCKED", "RESERVED", "OUTOFORDER", "INOPERATIVE"];
const FREE = 1;

/**
 * Where a site's text takes its live parts: at the end of each connector and of the location.
 * JSON has no raw control characters.
 */
const LIVE = "\u0001";

const TWO_DIGITS = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
/** The last date written: most reports are from today, and a cache file has ~145,000. */
let day = -1;
let date = "";

/** "2026-12-23T11:51:17Z" for whole epoch seconds. */
function isoOf(seconds: number): string {
  const time = seconds % 86_400;
  if (seconds - time !== day) {
    day = seconds - time;
    date = new Date(day * 1000).toISOString().slice(0, 11);
  }
  const hours = TWO_DIGITS[Math.floor(time / 3600)];
  const minutes = TWO_DIGITS[Math.floor(time / 60) % 60];
  return `${date}${hours}:${minutes}:${TWO_DIGITS[time % 60]}Z`;
}

export class OcpdbSites extends PackedLocations {
  // per site
  private readonly stops = new Column(new Uint8Array(0));
  /** The end of each site's charge points; they are numbered in the order of the sites. */
  private readonly pointEnds = new Column(new Uint32Array(0));

  // per charge point
  private readonly siteOf = new Column(new Uint32Array(0));
  private readonly ids = new Texts();
  private readonly uids = new Texts();
  private readonly statuses = new Column(new Uint8Array(0));
  /** Epoch seconds of the report; 0: none, or written in another way (`otherTimes`). */
  private readonly times = new Column(new Uint32Array(0));
  private readonly otherTimes = new Map<number, string>();
  /** Epoch seconds, 0: unknown. */
  private readonly modifieds = new Column(new Float64Array(0));
  private readonly groupEnds = new Column(new Uint32Array(0));
  private readonly groups = new Column(new Uint16Array(0));

  /** What the polls find a charge point by: the OCPDB's record, or its EVSE id in an old cache. */
  private byKey: KeyIndex | undefined;
  private byId: KeyIndex | undefined;

  /** Charge points the polls can update. */
  get points(): number {
    return this.byKey?.size ?? 0;
  }

  /** All charge points, numbered from 0. */
  get pointCount(): number {
    return this.siteOf.length;
  }

  addSite({ loc, evses, stopped }: OcpdbSite): void {
    const row = this.added;
    // the counts and the time come from the states, also for a site from the cache
    const { updated: _updated, ...rest } = loc;
    const connectors = loc.connectors.map(({ available: _available, ...c }) => ({
      ...c,
      available: LIVE,
    }));
    // quotes in the feed's texts are escaped: these are only the keys set here
    const text = JSON.stringify({ ...rest, connectors, updated: LIVE })
      .replaceAll(',"available":"\\u0001"', LIVE)
      .replace(',"updated":"\\u0001"', LIVE);
    this.addText(loc, text);
    this.stops.push(stopped ? 1 : 0);
    for (const e of evses) {
      this.siteOf.push(row);
      this.ids.push(e.id);
      this.uids.push(e.uid ?? "");
      this.statuses.push(0);
      this.times.push(0);
      this.modifieds.push(0);
      for (const g of e.groups) this.groups.push(g);
      this.groupEnds.push(this.groups.length);
      this.setState(this.siteOf.length - 1, e);
    }
    this.pointEnds.push(this.siteOf.length);
  }

  /**
   * Ends the adding. `ranked`: all sites, the ones to prefer first. The same charge points come
   * through two hubs (Eco-Movement and e-clearing.net, ~100 sites): one pin; a charge point id
   * belongs to the first site that has it, and the polls only update that one, so a later site
   * that shares some keeps no state for them. A download takes up to two hours: where a poll
   * meanwhile brought a newer state to the `old` sites than the page had, that one is kept.
   */
  settle(ranked: Uint32Array, old?: OcpdbSites): void {
    for (const c of [
      this.stops,
      this.pointEnds,
      this.siteOf,
      this.ids,
      this.uids,
      this.statuses,
      this.times,
      this.modifieds,
      this.groupEnds,
      this.groups,
    ])
      c.trim();
    const byId = new KeyIndex(this.siteOf.length, (p) => this.ids.get(p));
    const byKey = new KeyIndex(this.siteOf.length, (p) => this.uids.get(p) || this.ids.get(p));
    this.byId = byId;
    this.byKey = byKey;
    const kept = ranked.filter((row) => {
      const points = this.pointsOf(row).map((p) => ({ p, id: this.ids.get(p) }));
      const known = points.filter(({ id }) => id && byId.get(id) !== undefined);
      if (known.length && known.length === points.filter(({ id }) => id).length) return false;
      for (const { p, id } of points) {
        if (id && byId.get(id) !== undefined) {
          this.setState(p, {});
          continue;
        }
        if (id) byId.set(id, p);
        const key = this.uids.get(p) || id;
        if (!key) continue;
        byKey.set(key, p);
        const before = old?.point(key) ?? old?.point(id);
        if (old && before !== undefined && old.modified(before) > this.modified(p))
          this.setState(p, old.state(before));
      }
      return true;
    });
    this.seal(kept);
  }

  /** The charge point of a record's `uid` (or, from an old cache, of an EVSE id). */
  point(key: string): number | undefined {
    return this.byKey?.get(key);
  }

  /** A partially reported group has no count. Its individual reports still rule out
   * an older, conflicting city count. */
  conflicts(id: string, row: number, free: boolean, at: number): boolean {
    const p = this.point(id);
    if (p === undefined || this.siteOf.array[p] !== row) return true;
    const status = this.statuses.array[p];
    return (
      !!status && (status === FREE) !== free && (this.times.array[p] ?? 0) >= Math.floor(at / 1000)
    );
  }

  override evseIdsOf(row: number): string[] {
    return this.pointsOf(row).map((p) => this.ids.get(p));
  }

  override rowOfEvse(id: string): number | undefined {
    const p = this.byId?.get(id);
    return p === undefined ? undefined : this.siteOf.array[p];
  }

  /** Puts a state in place of an earlier one; says whether the status changed. */
  setState(point: number, state: OcpdbState): boolean {
    const status = STATUSES.indexOf(state.status ?? "") + 1;
    const changed = this.statuses.array[point] !== status;
    this.statuses.array[point] = status;
    this.modifieds.array[point] = state.modified ?? 0;
    this.otherTimes.delete(point);
    const seconds = Date.parse(state.at ?? "") / 1000;
    const plain =
      Number.isInteger(seconds) && seconds > 0 && seconds < 2 ** 32 && isoOf(seconds) === state.at;
    this.times.array[point] = plain ? seconds : 0;
    if (state.at && !plain) this.otherTimes.set(point, state.at);
    return changed;
  }

  /** `setState` for a feed that sends all states each time (`at` in ms); whether it has one now. */
  setStatus(point: number, status: string | undefined, at: number): boolean {
    const value = STATUSES.indexOf(status ?? "") + 1;
    this.statuses.array[point] = value;
    this.times.array[point] = value ? Math.floor(at / 1000) : 0;
    if (this.otherTimes.size) this.otherTimes.delete(point);
    return value > 0;
  }

  modified(point: number): number {
    return this.modifieds.array[point] as number;
  }

  private at(point: number): string | undefined {
    const seconds = this.times.array[point];
    return seconds ? isoOf(seconds) : this.otherTimes.get(point);
  }

  private state(point: number): OcpdbState {
    const state: OcpdbState = {};
    const status = STATUSES[(this.statuses.array[point] as number) - 1];
    const at = this.at(point);
    if (status) state.status = status;
    if (at) state.at = at;
    if (this.modified(point)) state.modified = this.modified(point);
    return state;
  }

  private pointsOf(row: number): number[] {
    const from = row ? (this.pointEnds.array[row - 1] as number) : 0;
    return Array.from({ length: (this.pointEnds.array[row] as number) - from }, (_, i) => from + i);
  }

  private groupsOf(point: number): Uint16Array {
    const from = point ? this.groupEnds.array[point - 1] : 0;
    return this.groups.array.subarray(from, this.groupEnds.array[point]);
  }

  /** Whether the site's source stopped sending states: single reports don't count then. */
  stopped(point: number): boolean {
    return this.stops.array[this.siteOf.array[point] as number] === 1;
  }

  /**
   * Forgets a site's states: for a source that stopped sending them (EnBW and Tesla in December
   * 2026 for days), its last counts would look live. The site keeps its plugs and prices.
   */
  forgetStates(row: number): void {
    this.stops.array[row] = 1;
    for (const p of this.pointsOf(row)) this.setState(p, { modified: this.modified(p) });
  }

  /**
   * The site with its free counts and the time of the newest report behind them. A group has a
   * count when all of its charge points report a state ("0 of 2 free" with one of them unknown
   * would read as full).
   */
  override json(row: number): string {
    const parts = super.json(row).split(LIVE);
    const free: Array<number | undefined> = new Array(parts.length - 2).fill(undefined);
    const unknown = new Set<number>();
    const points = this.pointsOf(row);
    for (const p of points) {
      const status = this.statuses.array[p];
      for (const g of this.groupsOf(p))
        if (status) free[g] = (free[g] ?? 0) + (status === FREE ? 1 : 0);
        else unknown.add(g);
    }
    for (const g of unknown) free[g] = undefined;
    let newest: number | undefined;
    let newestAt = 0;
    for (const p of points) {
      if (!this.statuses.array[p]) continue;
      const seconds = this.times.array[p] as number;
      if (!seconds && !this.otherTimes.has(p)) continue;
      if (!this.groupsOf(p).some((g) => free[g] !== undefined)) continue;
      const at = seconds ? seconds * 1000 : Date.parse(this.otherTimes.get(p) as string);
      if (newest !== undefined && !(at > newestAt)) continue;
      newest = p;
      newestAt = at;
    }
    let out = parts[0] as string;
    free.forEach((n, g) => {
      if (n !== undefined) out += `,"available":${n}`;
      out += parts[g + 1];
    });
    if (newest !== undefined) out += `,"updated":${JSON.stringify(this.at(newest))}`;
    return out + parts.at(-1);
  }

  /** The site as JSON of an `OcpdbSite`, for the cache. */
  siteJson(row: number): string {
    const evses = this.pointsOf(row).map((p): OcpdbEvse => {
      const evse: OcpdbEvse = {
        id: this.ids.get(p),
        ...this.state(p),
        groups: [...this.groupsOf(p)],
      };
      const uid = this.uids.get(p);
      if (uid) evse.uid = uid;
      return evse;
    });
    const stopped = this.stops.array[row] ? ',"stopped":true' : "";
    return `{"loc":${this.json(row)},"evses":${JSON.stringify(evses)}${stopped}}`;
  }
}
