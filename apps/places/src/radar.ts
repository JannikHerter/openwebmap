import type { RadarFramesResponse } from "@openwebmap/shared";
import { decodePng, encodePng } from "./png.ts";
import { buildLookup, composite, type Lookup } from "./radar/composite.ts";
import type { ForeignRadar } from "./radar/foreign.ts";

/**
 * Rain radar from DWD Open Data: the German radar composite with its two-hour nowcast
 * (`dwd:Niederschlagsradar`, 1 km, every 5 minutes). Licence: GeoNutzV / CC BY 4.0, source
 * "Deutscher Wetterdienst". The composite reaches into NL, BE and LU near the border.
 *
 * Switzerland's and Austria's own products are drawn into DWD's images (`radar/`): DWD's
 * composite has no data south of the Alps and east of ~14° E. MeteoSwiss's radar (OGD) in
 * Switzerland and Liechtenstein, GeoSphere Austria's nowcast (CC BY 4.0) in Austria, and both
 * where DWD has none. Only for clients that credit them (`?sources=meteoswiss,geosphere`, see
 * `RADAR_FOREIGN_SOURCES`): older ones credit DWD alone and get DWD's image as it is.
 *
 * Browsers only see our frames, each one image of the whole radar area (DWD takes seconds
 * per request, tile by tile the overlay took ~20 s to appear). Only frames in the product's
 * window can be requested, so the proxy can't fetch arbitrary times from DWD.
 */
export const RADAR_WMS = "https://maps.dwd.de/geoserver/dwd/wms";
export const RADAR_CAPABILITIES =
  "https://maps.dwd.de/geoserver/dwd/Niederschlagsradar/wms?service=WMS&version=1.3.0&request=GetCapabilities";
const LAYER = "dwd:Niederschlagsradar";
/** The product ends with its forecast: the last frame is two hours after the last measurement. */
const NOWCAST_MS = 2 * 3600_000;
const FRAME_STEP_MS = 15 * 60_000;
const HISTORY_MS = 60 * 60_000;
export const RADAR_MIN_ZOOM = 4;
/** 1 km pixels: more zoom only makes them bigger (the client's layer zoom range). */
export const RADAR_MAX_ZOOM = 10;
export const RADAR_BOUNDS: [number, number, number, number] = [1.5, 45.5, 18.5, 56];

const CAPS_TTL_MS = 2 * 60_000;
/** Frames of the last hour, the forecast and some slack after the product moved on. */
const MAX_IMAGES = 40;
/**
 * DWD answers one image at a time in seconds; two at once is plenty for fetching ahead. One more
 * is kept for a frame someone asked for, which goes before the frames fetched ahead (a frame list
 * queues all of them: a frame shown behind them took ~50 s).
 */
const PARALLEL = 2;
/** A frame asked for this recently goes first when its download is queued. */
const ASKED_MS = 60_000;
const FORECAST_TTL_MS = 5 * 60_000;
/** A frame made this recently is answered at once while it is made again (a forecast). */
const STALE_MS = 15 * 60_000;
/**
 * Each national product doesn't hold up DWD's frame longer than this (or DWD's own download):
 * one that isn't there in time is left out, and the frame made again once it is.
 */
const FOREIGN_DEADLINE_MS = 6_000;
/** A frame without all products that didn't replace an older one is tried again after this. */
const RETRY_PARTIAL_MS = 60_000;
/** While someone looked at the radar this recently, new frames are fetched ahead. */
const WARM_WHILE_USED_MS = 10 * 60_000;
/** ~1 km per pixel over the area: the radar's own resolution. */
export const RADAR_IMAGE_WIDTH = 1200;

/** "2026-11-24T15:00:00.000Z" ↔ frame id "202611241500". */
export function frameId(iso: string): string {
  return iso.slice(0, 16).replace(/[-:T]/g, "");
}

export function frameTime(id: string): string {
  return `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(8, 10)}:${id.slice(10, 12)}:00.000Z`;
}

/** The end of the time dimension `start/end/PT5M` in the layer's capabilities. */
export function parseRadarEnd(capabilities: string): number | undefined {
  const m = /<Dimension name="time"[^>]*>\s*[^/<]+\/([^/<]+)\/PT\d+M/.exec(capabilities);
  const end = m?.[1] ? Date.parse(m[1]) : Number.NaN;
  return Number.isFinite(end) ? end : undefined;
}

const STEP_MS = 5 * 60_000;

/**
 * Frames on fixed quarter hours (so their ids stay the same from one update to the next),
 * plus the latest measurement as "now". The last hour and the two-hour forecast.
 */
export function radarFrames(end: number): RadarFramesResponse {
  const observed = Math.floor((end - NOWCAST_MS) / STEP_MS) * STEP_MS;
  const times = new Set<number>([observed]);
  const first = Math.ceil((observed - HISTORY_MS) / FRAME_STEP_MS) * FRAME_STEP_MS;
  for (let t = first; t <= end; t += FRAME_STEP_MS) times.add(t);
  const frames = [...times]
    .sort((a, b) => a - b)
    .map((t) => {
      const iso = new Date(t).toISOString();
      return { id: frameId(iso), time: iso, forecast: t > observed };
    });
  return {
    frames,
    now: frameId(new Date(observed).toISOString()),
    minZoom: RADAR_MIN_ZOOM,
    maxZoom: RADAR_MAX_ZOOM,
    bounds: RADAR_BOUNDS,
  };
}

/**
 * Any 5-minute time in the product's window is a valid frame, so browsers that still hold
 * the previous list of frames keep getting images.
 */
export function frameInWindow(
  id: string,
  end: number,
): { time: string; forecast: boolean } | undefined {
  if (!/^\d{12}$/.test(id)) return undefined;
  const time = frameTime(id);
  const t = Date.parse(time);
  if (!Number.isFinite(t) || t % STEP_MS !== 0) return undefined;
  const observed = end - NOWCAST_MS;
  if (t < observed - HISTORY_MS - 30 * 60_000 || t > end) return undefined;
  return { time, forecast: t > observed };
}

const mercX = (lon: number) => (lon * 20037508.34) / 180;
const mercY = (lat: number) =>
  (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * 20037508.34) / Math.PI;

/** The whole radar area (RADAR_BOUNDS) in Web Mercator, as the map draws it. */
export function radarImageUrl(time: string): string {
  const [w, s, e, n] = RADAR_BOUNDS;
  const [x0, y0, x1, y1] = [mercX(w), mercY(s), mercX(e), mercY(n)];
  const bbox = [x0, y0, x1, y1];
  const height = Math.round(RADAR_IMAGE_WIDTH * ((y1 - y0) / (x1 - x0)));
  const params = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: LAYER,
    STYLES: "",
    CRS: "EPSG:3857",
    BBOX: bbox.map((v) => v.toFixed(0)).join(","),
    WIDTH: String(RADAR_IMAGE_WIDTH),
    HEIGHT: String(height),
    FORMAT: "image/png",
    TRANSPARENT: "true",
    TIME: time,
  });
  return `${RADAR_WMS}?${params}`;
}

/**
 * `partial`: the national products aren't (all) in it yet (late or failed): clients should
 * ask again soon rather than keep it for the usual 5 minutes.
 */
export type RadarImage =
  | { status: "ok"; body: Buffer; partial?: boolean }
  | { status: "unknown-frame" | "error" };

/**
 * The national products' ids in `?sources=` (the credits a client shows): the frames with them
 * drawn in are only for clients that name both.
 */
export const RADAR_FOREIGN_SOURCES = ["meteoswiss", "geosphere"];

/** `final`: kept for good (a measured frame with every source); else made again after a while. */
interface CachedImage {
  body: Buffer;
  at: number;
  forecast: boolean;
  final: boolean;
  partial: boolean;
  /** Not made again before (a new one without all products was dropped for it). */
  keepUntil?: number;
}

type Made = { image: RadarImage; final: boolean; partial?: boolean };

/** Country outlines (rings of lon/lat) for the national products' areas. */
export type RadarOutlines = Partial<Record<"CH" | "LI" | "AT", Array<Array<[number, number]>>>>;

export class RadarService {
  private capabilities: { at: number; frames: RadarFramesResponse } | undefined;
  /** DWD's frames as DWD sends them. */
  private readonly images = new Map<string, CachedImage>();
  /** The frames with the national products drawn in. */
  private readonly composites = new Map<string, CachedImage>();
  private end = 0;
  private usedAt = 0;
  private readonly inflight = new Map<string, Promise<RadarImage>>();
  /** A re-make queued after the one in flight: late products that come meanwhile join it. */
  private readonly again = new Map<string, Promise<RadarImage>>();
  private active = 0;
  private readonly waiting: Array<{ time: string; start: () => void }> = [];
  /** Frame times someone asked for (not fetched ahead), and when. */
  private readonly asked = new Map<string, number>();
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  private readonly foreign: { radar: ForeignRadar; outlines: RadarOutlines } | undefined;
  private lookup: Lookup | undefined;

  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = globalThis.fetch,
    foreign?: { radar: ForeignRadar; outlines: RadarOutlines },
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.foreign = foreign;
    // the national grids and the pixel lookup (~25 MB) only while someone looks at the radar
    if (foreign) setInterval(() => this.trim(), 60_000).unref();
  }

  /** Drops what only making frames needs when nobody has looked at the radar for a while. */
  trim(): void {
    if (Date.now() - this.usedAt < WARM_WHILE_USED_MS) return;
    this.lookup = undefined;
    this.foreign?.radar.clear();
  }

  private refreshing: Promise<RadarFramesResponse> | undefined;

  /**
   * The frame list. Once there is one, a stale list (within the product's window) is answered
   * at once and refreshed in the background: DWD's capabilities can take 8 s.
   */
  async frames(): Promise<RadarFramesResponse> {
    const now = Date.now();
    if (this.capabilities && now - this.capabilities.at < CAPS_TTL_MS)
      return this.capabilities.frames;
    this.refreshing ??= this.loadFrames().finally(() => {
      this.refreshing = undefined;
    });
    if (this.capabilities && now - this.capabilities.at < 10 * 60_000) {
      this.refreshing.catch(() => {});
      return this.capabilities.frames;
    }
    return this.refreshing;
  }

  private async loadFrames(): Promise<RadarFramesResponse> {
    const now = Date.now();
    let end: number | undefined;
    try {
      const res = await this.fetchImpl(RADAR_CAPABILITIES, {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`radar capabilities: HTTP ${res.status}`);
      end = parseRadarEnd(await res.text());
      if (end === undefined) throw new Error("radar capabilities without a time dimension");
    } catch (err) {
      console.warn(`radar: ${(err as Error).message}`);
      // DWD's map server has short outages: the last list (up to two hours old: its frames
      // are still in the product's window) beats an empty overlay
      if (this.capabilities && now - this.capabilities.at < 2 * 3600_000)
        return this.capabilities.frames;
      throw err;
    }
    const frames = radarFrames(end);
    this.capabilities = { at: now, frames };
    this.end = end;
    return frames;
  }

  /**
   * Starts fetching the frames that aren't cached yet, in the background: by the time someone
   * plays the animation, most are there. Only while the radar is being looked at.
   */
  warm(): void {
    this.usedAt = Date.now();
    const frames = this.capabilities?.frames.frames ?? [];
    // (with the national products whenever they are on: older Android builds that don't ask
    // for them get DWD's frames, made on the way anyway)
    for (const f of [...frames].reverse())
      void this.image(f.id, false, this.foreign !== undefined).catch(() => {});
  }

  /** `foreign`: with the national products drawn in (for a client that credits them). */
  async image(id: string, used = true, foreign = false): Promise<RadarImage> {
    if (used) this.usedAt = Date.now();
    await this.frames();
    const frame = frameInWindow(id, this.end);
    if (!frame) return { status: "unknown-frame" };
    if (used) {
      // (also when it is already queued to be fetched ahead: this request joins that download)
      this.asked.set(frame.time, Date.now());
      this.dispatch();
    }
    if (!foreign || !this.foreign) return this.dwd(id, frame, used);
    return this.composite(id, frame, used);
  }

  /**
   * `fresh`: made again now, whatever is cached (once a national product came in late, at
   * `since`: not if a frame with all of them was made after that).
   */
  private composite(
    id: string,
    frame: { time: string; forecast: boolean },
    used: boolean,
    fresh = false,
    since?: number,
  ) {
    const make = () => this.render(id, frame);
    return this.cached(this.composites, `all:${id}`, id, frame, used, make, true, fresh, since);
  }

  /** `stale`: a forecast frame made a few minutes ago may be answered while it is made again. */
  private dwd(id: string, frame: { time: string; forecast: boolean }, used: boolean, stale = true) {
    return this.cached(
      this.images,
      `dwd:${id}`,
      id,
      frame,
      used,
      async () => {
        const image = await this.download(frame.time);
        return { image, final: !frame.forecast };
      },
      stale,
    );
  }

  /**
   * A frame from `cache`, else made (once at a time). A measured frame with every source is
   * kept for good, others are made again after FORECAST_TTL_MS: until then, one made in the
   * last STALE_MS is answered at once (unless it was a forecast and the time is measured now).
   */
  private async cached(
    cache: Map<string, CachedImage>,
    key: string,
    id: string,
    frame: { forecast: boolean },
    used: boolean,
    make: () => Promise<Made>,
    stale = true,
    fresh = false,
    since?: number,
  ): Promise<RadarImage> {
    const hit = cache.get(id);
    const age = hit ? Date.now() - hit.at : Number.POSITIVE_INFINITY;
    const same = hit?.forecast === frame.forecast;
    // (one kept over a new one without all products: asked for again soon, like that one)
    const answer = (h: CachedImage): RadarImage => ({
      status: "ok",
      body: h.body,
      partial: h.partial || Date.now() < (h.keepUntil ?? 0),
    });
    if (
      !fresh &&
      hit &&
      same &&
      (hit.final || age < FORECAST_TTL_MS || Date.now() < (hit.keepUntil ?? 0))
    )
      return answer(hit);
    // (made again for a late product, which a complete frame made since then has already)
    if (fresh && since !== undefined && hit && same && !hit.partial && hit.at >= since)
      return answer(hit);
    if (!used && Date.now() - this.usedAt > WARM_WHILE_USED_MS)
      return hit && same ? answer(hit) : { status: "error" };
    let pending = this.inflight.get(key);
    // made again while it is being made (a product came late): after that one, which may not
    // have it, not joined to it
    if (pending && fresh) {
      let queued = this.again.get(key);
      if (!queued) {
        queued = pending
          .catch(() => {})
          .then(() => {
            this.again.delete(key);
            return this.cached(cache, key, id, frame, used, make, stale, true, since);
          });
        this.again.set(key, queued);
      }
      return queued;
    }
    if (!pending) {
      pending = make()
        .then(({ image, final, partial = false }): RadarImage => {
          if (image.status !== "ok") return image;
          // a frame without all national products doesn't replace one with them made in the
          // last STALE_MS: the old one is answered (and asked for again soon) meanwhile
          const prev = cache.get(id);
          if (
            partial &&
            prev &&
            !prev.partial &&
            prev.forecast === frame.forecast &&
            Date.now() - prev.at < STALE_MS
          ) {
            prev.keepUntil = Date.now() + RETRY_PARTIAL_MS;
            return { status: "ok", body: prev.body, partial: true };
          }
          cache.delete(id);
          if (cache.size >= MAX_IMAGES) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          const entry = {
            body: image.body,
            at: Date.now(),
            forecast: frame.forecast,
            final,
            partial,
          };
          cache.set(id, entry);
          return answer(entry);
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    if (stale && !fresh && hit && same && age < STALE_MS) {
      pending.catch(() => {});
      return answer(hit);
    }
    return pending;
  }

  /**
   * DWD's image of the frame with the national products drawn in. Not final when one of them
   * didn't answer, or not within FOREIGN_DEADLINE_MS (then the frame is made again as soon as
   * they are there). A failed composite serves DWD's image as it is.
   */
  private async render(id: string, frame: { time: string; forecast: boolean }): Promise<Made> {
    const foreign = this.foreign;
    const deadline = Date.now() + FOREIGN_DEADLINE_MS;
    // each product left out at the deadline (ForeignRadar.layers), or all of them if layers()
    // itself doesn't answer by then (a safety net)
    const pending = foreign?.radar.layers(Date.parse(frame.time), frame.forecast, deadline);
    pending?.catch(() => {});
    // (not a stale DWD forecast: the composite is kept as new for 5 minutes)
    const image = await this.dwd(id, frame, true, false);
    const dwdAt = Date.now();
    if (image.status !== "ok" || !foreign || !pending) return { image, final: false };
    let timer: NodeJS.Timeout | undefined;
    let layers = await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, deadline + 500 - Date.now()));
      }),
    ]).finally(() => clearTimeout(timer));
    if (!layers) {
      // too slow: DWD's frame now, the composite once the national products are there
      // (only when they brought something: else the next request tries, not a loop)
      void pending
        .then((late) => {
          if (!late.ch && !late.at) return;
          return this.composite(id, frame, false, true, Date.now());
        })
        .catch(() => {});
      return { image, final: false, partial: true };
    }
    // DWD's image came after the deadline: what came meanwhile is drawn in too (from memory)
    if (layers.late && dwdAt > deadline) {
      const now = await foreign.radar
        .layers(Date.parse(frame.time), frame.forecast, Date.now())
        .catch(() => undefined);
      if (now) layers = now;
    }
    // each product that comes later still: the frame made again with it
    for (const late of layers.late ?? [])
      void late
        .then((brought) => {
          if (brought) return this.composite(id, frame, false, true, Date.now());
        })
        .catch(() => {});
    const final = !frame.forecast && layers.complete;
    const partial = !layers.complete;
    try {
      const rgba = decodePng(image.body);
      if (this.lookup?.width !== rgba.width || this.lookup.height !== rgba.height)
        this.lookup = buildLookup(rgba.width, rgba.height, RADAR_BOUNDS, foreign.outlines);
      if (!composite(rgba, this.lookup, layers)) return { image, final, partial };
      return { image: { status: "ok", body: encodePng(rgba) }, final, partial };
    } catch (err) {
      console.warn(`radar: composite ${frame.time}: ${(err as Error).message}`);
      return { image, final: false, partial: true };
    }
  }

  private isAsked(time: string): boolean {
    const at = this.asked.get(time);
    if (at === undefined) return false;
    if (Date.now() - at < ASKED_MS) return true;
    this.asked.delete(time);
    return false;
  }

  /** Starts queued downloads: frames asked for first (in the slot kept for them), then the rest. */
  private dispatch(): void {
    while (this.waiting.length > 0) {
      const i = this.waiting.findIndex((w) => this.isAsked(w.time));
      if (this.active >= (i >= 0 ? PARALLEL + 1 : PARALLEL)) return;
      const [next] = this.waiting.splice(Math.max(i, 0), 1);
      if (!next) return;
      this.asked.delete(next.time);
      this.active += 1;
      next.start();
    }
  }

  private async download(time: string): Promise<RadarImage> {
    await new Promise<void>((start) => {
      this.waiting.push({ time, start });
      this.dispatch();
    });
    try {
      const res = await this.fetchImpl(radarImageUrl(time), {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(45_000),
      });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !type.startsWith("image/png")) return { status: "error" };
      return { status: "ok", body: Buffer.from(await res.arrayBuffer()) };
    } catch {
      return { status: "error" };
    } finally {
      this.active -= 1;
      this.dispatch();
    }
  }
}
