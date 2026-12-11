import type { RadarFramesResponse } from "@openwebmap/shared";
import { buildLookup, composite, type Lookup } from "./radar/composite.ts";
import type { ForeignRadar } from "./radar/foreign.ts";
import { decodePng, encodePng } from "./radar/png.ts";

/**
 * Rain radar from DWD Open Data: the German radar composite with its two-hour nowcast
 * (`dwd:Niederschlagsradar`, 1 km, every 5 minutes). Licence: GeoNutzV / CC BY 4.0, source
 * "Deutscher Wetterdienst". The composite reaches into NL, BE and LU near the border.
 *
 * Switzerland's and Austria's own products are drawn into DWD's images (`radar/`): DWD's
 * composite has no data south of the Alps and east of ~14° E. MeteoSwiss's radar (OGD) in
 * Switzerland and Liechtenstein, GeoSphere Austria's nowcast (CC BY 4.0) in Austria, and both
 * where DWD has none.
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
/** DWD answers one image at a time in seconds; two at once is plenty. */
const PARALLEL = 2;
const FORECAST_TTL_MS = 5 * 60_000;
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

export type RadarImage = { status: "ok"; body: Buffer } | { status: "unknown-frame" | "error" };

/** Country outlines (rings of lon/lat) for the national products' areas. */
export type RadarOutlines = Partial<Record<"CH" | "LI" | "AT", Array<Array<[number, number]>>>>;

export class RadarService {
  private capabilities: { at: number; frames: RadarFramesResponse } | undefined;
  /** `forecast`: asked again after FORECAST_TTL_MS (also a frame a national source was missing in). */
  private readonly images = new Map<string, { body: Buffer; at: number; forecast: boolean }>();
  private end = 0;
  private usedAt = 0;
  private readonly inflight = new Map<string, Promise<{ image: RadarImage; complete: boolean }>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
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
    for (const f of [...frames].reverse()) void this.image(f.id, false).catch(() => {});
  }

  async image(id: string, used = true): Promise<RadarImage> {
    if (used) this.usedAt = Date.now();
    await this.frames();
    const frame = frameInWindow(id, this.end);
    if (!frame) return { status: "unknown-frame" };
    const cached = this.images.get(id);
    // a forecast is recomputed every 5 minutes, a measurement never changes
    if (cached && (!cached.forecast || Date.now() - cached.at < FORECAST_TTL_MS))
      return { status: "ok", body: cached.body };
    if (!used && Date.now() - this.usedAt > WARM_WHILE_USED_MS) return { status: "error" };
    let pending = this.inflight.get(id);
    if (!pending) {
      pending = this.render(frame).finally(() => this.inflight.delete(id));
      this.inflight.set(id, pending);
    }
    const { image: result, complete } = await pending;
    if (result.status === "ok") {
      this.images.delete(id);
      if (this.images.size >= MAX_IMAGES) {
        const oldest = this.images.keys().next().value;
        if (oldest !== undefined) this.images.delete(oldest);
      }
      this.images.set(id, {
        body: result.body,
        at: Date.now(),
        forecast: frame.forecast || !complete,
      });
    }
    return result;
  }

  /**
   * DWD's image of the frame with the national products drawn in. `complete`: false when one
   * of them didn't answer (the frame is made again in a few minutes, not kept for good). A
   * failed composite serves DWD's image as it is.
   */
  private async render(frame: {
    time: string;
    forecast: boolean;
  }): Promise<{ image: RadarImage; complete: boolean }> {
    const [image, layers] = await Promise.all([
      this.download(frame.time),
      this.foreign?.radar.layers(Date.parse(frame.time), frame.forecast),
    ]);
    if (image.status !== "ok" || !this.foreign || !layers) return { image, complete: true };
    try {
      const rgba = decodePng(image.body);
      if (this.lookup?.width !== rgba.width || this.lookup.height !== rgba.height)
        this.lookup = buildLookup(rgba.width, rgba.height, RADAR_BOUNDS, this.foreign.outlines);
      if (!composite(rgba, this.lookup, layers)) return { image, complete: layers.complete };
      return { image: { status: "ok", body: encodePng(rgba) }, complete: layers.complete };
    } catch (err) {
      console.warn(`radar: composite ${frame.time}: ${(err as Error).message}`);
      return { image, complete: false };
    }
  }

  private async download(time: string): Promise<RadarImage> {
    while (this.active >= PARALLEL)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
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
      this.waiting.shift()?.();
    }
  }
}
