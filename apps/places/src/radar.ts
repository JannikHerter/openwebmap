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
const MAX_TILES = 6000;
const PARALLEL = 6;
const FORECAST_TTL_MS = 5 * 60_000;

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
 * Any 5-minute time in the product's window is a valid tile request, so browsers that still
 * hold the previous list of frames keep getting tiles.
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
  private readonly tiles = new Map<string, { body: Buffer; at: number; forecast: boolean }>();
  private end = 0;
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
    this.end = end;
    return frames;
  }

  async tile(id: string, z: number, x: number, y: number): Promise<RadarTile> {
    if (z < RADAR_MIN_ZOOM || z > RADAR_MAX_ZOOM || !validTile(z, x, y))
      return { status: "unknown-frame" };
    await this.frames();
    const frame = frameInWindow(id, this.end);
    if (!frame) return { status: "unknown-frame" };
    const key = `${id}/${z}/${x}/${y}`;
    const cached = this.tiles.get(key);
    // a forecast is recomputed every 5 minutes, a measurement never changes
    if (cached && (!cached.forecast || Date.now() - cached.at < FORECAST_TTL_MS))
      return { status: "ok", body: cached.body };
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.download(frame.time, z, x, y).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    const result = await pending;
    if (result.status === "ok") {
      this.tiles.delete(key);
      if (this.tiles.size >= MAX_TILES) {
        const oldest = this.tiles.keys().next().value;
        if (oldest !== undefined) this.tiles.delete(oldest);
      }
      this.tiles.set(key, { body: result.body, at: Date.now(), forecast: frame.forecast });
    }
    return result;
  }

  private async download(time: string, z: number, x: number, y: number): Promise<RadarTile> {
    while (this.active >= PARALLEL)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
    try {
      const res = await this.fetchImpl(radarTileUrl(time, z, x, y), {
        headers: { "user-agent": this.userAgent },
        signal: AbortSignal.timeout(30_000),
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
