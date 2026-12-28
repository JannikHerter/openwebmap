import type { FuelKind, FuelPrices, FuelStation } from "@openwebmap/shared";
import type { FeedStation, FuelFeed } from "./feeds.ts";

const KINDS: readonly FuelKind[] = ["petrol", "e5", "e10", "super98", "diesel", "lpg", "e85"];
const MINUTE = 60_000;
/** A price nobody has confirmed for longer isn't shown (a closed station, a feed that stopped). */
const MAX_AGE_MIN = 60 * 24 * 60;

/** The offset of a zone at a wall clock time there ("+01:00"), remembered per hour. */
function offsets(timeZone: string, instants = false): (wall: number) => string {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
  const at = (ms: number) => {
    const name = format.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? "";
    return name.slice(3) || "+00:00"; // "GMT+01:00", "GMT"
  };
  const known = new Map<number, string>();
  return (wall) => {
    const hour = Math.floor(wall / 3600_000);
    let offset = known.get(hour);
    if (offset === undefined) {
      // the wall clock read as UTC is a few hours off: near a change of the clocks look again
      offset = at(wall);
      if (!instants) offset = at(wall + Date.parse(`1970-01-01T00:00:00${offset}`));
      if (known.size > 5000) known.clear();
      known.set(hour, offset);
    }
    return offset;
  };
}

type StationFeed = Pick<
  FuelFeed,
  "country" | "timeZone" | "currency" | "instants" | "maxPriceAgeMs"
> & { id: string };

/**
 * A country's stations in a few flat arrays: about 140 bytes each instead of 480 as objects
 * (measured with the 34,000 of France, Italy and Portugal).
 */
export class PackedStations {
  readonly count: number;
  /** The bytes kept. */
  readonly bytes: number;
  private readonly feed: StationFeed;
  private readonly offsetAt: (wall: number) => string;
  /** Longitude, latitude in millionths of a degree. */
  private readonly at: Int32Array;
  /** Per station and fuel: thousandths of the local currency, 0 = none. */
  private readonly prices: Uint32Array;
  /** … and the minute it was reported, UTC for feeds with instants. */
  private readonly times: Uint32Array;
  /** One bit per fuel: only with service. */
  private readonly served: Uint8Array;
  /** Where each station's text ends in `text`. */
  private readonly ends: Uint32Array;
  /** id, name, brand and address, a tab between them (the parsers leave none inside). */
  private readonly text: Buffer;

  constructor(feed: StationFeed, stations: Iterable<FeedStation>) {
    this.feed = feed;
    this.offsetAt = offsets(feed.timeZone, feed.instants);
    const at: number[] = [];
    const prices: number[] = [];
    const times: number[] = [];
    const served: number[] = [];
    const ends: number[] = [];
    const texts: Buffer[] = [];
    let end = 0;
    for (const s of stations) {
      if (!KINDS.some((k) => s.prices[k] !== undefined)) continue;
      at.push(Math.round(s.lngLat[0] * 1e6), Math.round(s.lngLat[1] * 1e6));
      let bits = 0;
      KINDS.forEach((kind, i) => {
        const value = Math.round((s.prices[kind] ?? 0) * 1000);
        if (!(value >= 0 && value <= 0xffffffff)) throw new Error("fuel price out of range");
        prices.push(value);
        times.push(Math.floor((s.times[kind] ?? 0) / MINUTE));
        if (s.served?.includes(kind)) bits |= 1 << i;
      });
      served.push(bits);
      const text = Buffer.from([s.id, s.name, s.brand ?? "", s.address ?? ""].join("\t"));
      texts.push(text);
      end += text.length;
      ends.push(end);
    }
    this.count = served.length;
    this.at = Int32Array.from(at);
    this.prices = Uint32Array.from(prices);
    this.times = Uint32Array.from(times);
    this.served = Uint8Array.from(served);
    this.ends = Uint32Array.from(ends);
    this.text = Buffer.concat(texts, end);
    this.bytes = [this.at, this.prices, this.times, this.served, this.ends, this.text].reduce(
      (sum, a) => sum + a.byteLength,
      0,
    );
  }

  /** When the newest price was reported (ms); not those a station dates in the future. */
  newest(now = Date.now()): number {
    // (no zone is more than a few hours ahead of UTC)
    const latest = now / MINUTE + (this.feed.instants ? 0 : 3 * 60);
    const newest = this.times.reduce((max, t) => (t > max && t <= latest ? t : max), 0);
    return Date.parse(this.iso(newest));
  }

  /** How many stations still have a current quote when the next file arrives. */
  freshCount(now: number): number {
    if (!this.feed.maxPriceAgeMs) return this.count;
    const oldest = (now - this.feed.maxPriceAgeMs) / MINUTE;
    let count = 0;
    for (let i = 0; i < this.times.length; i += KINDS.length) {
      if (KINDS.some((_, k) => (this.times[i + k] ?? 0) >= oldest)) count++;
    }
    return count;
  }

  inBbox(w: number, s: number, e: number, n: number, now = Date.now()): FuelStation[] {
    const [W, S, E, N] = [w * 1e6, s * 1e6, e * 1e6, n * 1e6];
    const oldest = (now - (this.feed.maxPriceAgeMs ?? MAX_AGE_MIN * MINUTE)) / MINUTE;
    const out: FuelStation[] = [];
    for (let i = 0; i < this.count; i++) {
      const x = this.at[2 * i] as number;
      const y = this.at[2 * i + 1] as number;
      if (x < W || x > E || y < S || y > N) continue;
      const station = this.station(i, oldest);
      if (station) out.push(station);
    }
    return out;
  }

  private station(i: number, oldest: number): FuelStation | undefined {
    const prices: FuelPrices = {};
    const minutes: Array<[FuelKind, number]> = [];
    const served: FuelKind[] = [];
    KINDS.forEach((kind, k) => {
      const price = this.prices[i * KINDS.length + k] as number;
      const minute = this.times[i * KINDS.length + k] as number;
      if (!price || minute < oldest) return;
      prices[kind] = price / 1000;
      minutes.push([kind, minute]);
      if ((this.served[i] as number) & (1 << k)) served.push(kind);
    });
    if (!minutes.length) return undefined;
    const newest = Math.max(...minutes.map(([, m]) => m));
    const older = minutes.filter(([, m]) => m !== newest);
    const [id, name = "", brand, address] = this.text
      .toString("utf8", i ? this.ends[i - 1] : 0, this.ends[i])
      .split("\t");
    return {
      id: `fuel:${this.feed.id}:${id}`,
      name,
      ...(brand ? { brand } : {}),
      ...(address ? { address } : {}),
      lngLat: [(this.at[2 * i] as number) / 1e6, (this.at[2 * i + 1] as number) / 1e6],
      country: this.feed.country,
      ...(this.feed.currency ? { currency: this.feed.currency } : {}),
      prices,
      updated: this.iso(newest),
      ...(older.length
        ? { times: Object.fromEntries(older.map(([kind, m]) => [kind, this.iso(m)])) }
        : {}),
      ...(served.length ? { served } : {}),
      source: this.feed.id,
    };
  }

  /** "2026-12-18T10:08+01:00": the station's clock, readable without knowing its zone. */
  private iso(minute: number): string {
    const ms = minute * MINUTE;
    const offset = this.offsetAt(ms);
    const wall = this.feed.instants ? ms - Date.parse(`1970-01-01T00:00:00${offset}`) : ms;
    return `${new Date(wall).toISOString().slice(0, 16)}${offset}`;
  }
}
