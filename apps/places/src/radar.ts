import type { RadarFramesResponse } from "@openwebmap/shared";
import { TILE_SIZE, tileBbox3857, validTile } from "./imagery.ts";

/**
 * Rain radar from DWD Open Data: the German radar composite with its two-hour nowcast
 * (`dwd:Niederschlagsradar`, 1 km, every 5 minutes). Licence: GeoNutzV / CC BY 4.0, source
 * "Deutscher Wetterdienst". The composite reaches into NL, BE and LU near the border.
 *
 * Browsers only see our frames and tiles; only frames we announced can be requested, so the
 * proxy can't be used to fetch arbitrary times from DWD.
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
/** 1 km pixels: more zoom only makes the tiles bigger. */
export const RADAR_MAX_ZOOM = 10;
export const RADAR_BOUNDS: [number, number, number, number] = [1.5, 45.5, 18.5, 56];

const CAPS_TTL_MS = 2 * 60_000;
const MAX_TILES = 3000;
const PARALLEL = 4;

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

/** The last hour and the forecast, every 15 minutes, aligned to the latest measurement. */
export function radarFrames(end: number): RadarFramesResponse {
  const observed = end - NOWCAST_MS;
  const frames: RadarFramesResponse["frames"] = [];
  for (let t = observed - HISTORY_MS; t <= end; t += FRAME_STEP_MS) {
    const iso = new Date(t).toISOString();
    frames.push({ id: frameId(iso), time: iso, forecast: t > observed });
  }
  return {
    frames,
    now: frameId(new Date(observed).toISOString()),
    minZoom: RADAR_MIN_ZOOM,
    maxZoom: RADAR_MAX_ZOOM,
    bounds: RADAR_BOUNDS,
  };
}

export function radarTileUrl(time: string, z: number, x: number, y: number): string {
  const bbox = tileBbox3857(z, x, y)
    .map((v) => v.toFixed(2))
    .join(",");
  const params = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: LAYER,
    STYLES: "",
    CRS: "EPSG:3857",
    BBOX: bbox,
    WIDTH: String(TILE_SIZE),
    HEIGHT: String(TILE_SIZE),
    FORMAT: "image/png",
    TRANSPARENT: "true",
    TIME: time,
  });
  return `${RADAR_WMS}?${params}`;
}

export type RadarTile = { status: "ok"; body: Buffer } | { status: "unknown-frame" | "error" };

export class RadarService {
  private capabilities: { at: number; frames: RadarFramesResponse } | undefined;
  private readonly tiles = new Map<string, Buffer>();
  private readonly inflight = new Map<string, Promise<RadarTile>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(userAgent: string, fetchImpl: typeof fetch = globalThis.fetch) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
  }

  async frames(): Promise<RadarFramesResponse> {
    const now = Date.now();
    if (this.capabilities && now - this.capabilities.at < CAPS_TTL_MS)
      return this.capabilities.frames;
    const res = await this.fetchImpl(RADAR_CAPABILITIES, {
      headers: { "user-agent": this.userAgent },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`radar capabilities: HTTP ${res.status}`);
    const end = parseRadarEnd(await res.text());
    if (end === undefined) throw new Error("radar capabilities without a time dimension");
    const frames = radarFrames(end);
    this.capabilities = { at: now, frames };
    // tiles of frames that are gone (or forecasts that have been recomputed) are dropped
    const keep = new Set(frames.frames.filter((f) => !f.forecast).map((f) => f.id));
    for (const key of this.tiles.keys())
      if (!keep.has(key.split("/")[0] ?? "")) this.tiles.delete(key);
    return frames;
  }

  async tile(id: string, z: number, x: number, y: number): Promise<RadarTile> {
    if (z < RADAR_MIN_ZOOM || z > RADAR_MAX_ZOOM || !validTile(z, x, y))
      return { status: "unknown-frame" };
    const frames = await this.frames();
    const frame = frames.frames.find((f) => f.id === id);
    if (!frame) return { status: "unknown-frame" };
    const key = `${id}/${z}/${x}/${y}`;
    const cached = this.tiles.get(key);
    if (cached) return { status: "ok", body: cached };
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.download(frame.time, z, x, y).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    const result = await pending;
    if (result.status === "ok") {
      if (this.tiles.size >= MAX_TILES) {
        const oldest = this.tiles.keys().next().value;
        if (oldest !== undefined) this.tiles.delete(oldest);
      }
      this.tiles.set(key, result.body);
    }
    return result;
  }

  private async download(time: string, z: number, x: number, y: number): Promise<RadarTile> {
    if (this.active >= PARALLEL) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
    try {
      const res = await this.fetchImpl(radarTileUrl(time, z, x, y), {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(20_000),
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
