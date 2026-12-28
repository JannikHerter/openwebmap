import type { RadarFramesResponse } from "@openwebmap/shared";
import { type Feed, feedOf, type OnDemand } from "./feeds.ts";
import { decodePng, encodeIndexedAlphaPng, encodePngAsync } from "./png.ts";
import { type Area, type AroundArea, DWD_AREA } from "./radar/area.ts";
import {
  buildLookup,
  composite,
  GREY_INDEX,
  type Lookup,
  NO_VALUE,
  RAIN_PALETTE,
} from "./radar/composite.ts";
import { type DpcRadar, fillDpc } from "./radar/dpc.ts";
import type { ForeignRadar, ForeignResult } from "./radar/foreign.ts";
import { breathe, Lane } from "./radar/lane.ts";
import type { OperaPicture, OperaRadar } from "./radar/opera.ts";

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
 * The rest of Europe is EUMETNET OPERA's composite (`radar/opera.ts`): in DWD's image where none
 * of the three measures, and in a second, coarser image around it (`around`). Again only for
 * clients that credit it. The second image can also show rain from Radar-DPC in OPERA gaps.
 * Neither has a forecast: there those places are DWD's grey, "no data".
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
 * Each other product doesn't hold up DWD's frame longer than this (or DWD's own download):
 * one that isn't there in time is left out, and the frame made again once it is.
 */
const FOREIGN_DEADLINE_MS = 6_000;
/** Give the smaller Radar-DPC files less time so OPERA can go out on its own. */
const DPC_DEADLINE_MS = 1_500;
/** Reading one of OPERA's composites that is there takes less than this. */
const READ_MS = 500;
/** A frame without all products that didn't replace an older one is tried again after this. */
const RETRY_PARTIAL_MS = 60_000;
/** While someone looked at the radar this recently, new frames are fetched ahead. */
const WARM_WHILE_USED_MS = 10 * 60_000;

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
 * plus the latest measurement as "now". The last hour and the two-hour forecast. `around`: the
 * image around DWD's, when there is one.
 */
export function radarFrames(end: number, around?: Area): RadarFramesResponse {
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
    bounds: DWD_AREA.bounds,
    ...(around ? { around: { bounds: around.bounds } } : {}),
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

/** DWD's whole area in Web Mercator, as the map draws it. */
export function radarImageUrl(time: string): string {
  const [w, s, e, n] = DWD_AREA.bounds;
  const bbox = [mercX(w), mercY(s), mercX(e), mercY(n)];
  const params = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: LAYER,
    STYLES: "",
    CRS: "EPSG:3857",
    BBOX: bbox.map((v) => v.toFixed(0)).join(","),
    WIDTH: String(DWD_AREA.width),
    HEIGHT: String(DWD_AREA.height),
    FORMAT: "image/png",
    TRANSPARENT: "true",
    TIME: time,
  });
  return `${RADAR_WMS}?${params}`;
}

/**
 * `partial`: the other products aren't (all) in it yet (late or failed): clients should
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
/** The same for OPERA, in the frames and around them. */
export const RADAR_OPERA_SOURCE = "opera";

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

/**
 * The image around DWD's from the class of each of its pixels (overwritten; none: nothing
 * measured), DWD's own part left transparent: it is drawn on the same map.
 */
async function drawAround(area: AroundArea, pixels?: Uint8Array): Promise<Buffer> {
  const { width, height, hole } = area;
  const indices = pixels ?? new Uint8Array(width * height).fill(GREY_INDEX);
  if (pixels)
    for (let i = 0; i < indices.length; i++) if (indices[i] === NO_VALUE) indices[i] = GREY_INDEX;
  for (let y = hole.y0; y < hole.y1; y++) indices.fill(0, y * width + hole.x0, y * width + hole.x1);
  return encodeIndexedAlphaPng(width, height, RAIN_PALETTE, indices);
}

/** What a frame has besides DWD's data: the national products, OPERA. */
interface Extras {
  foreign: boolean;
  opera: boolean;
}

interface Europe {
  radar: OperaRadar;
  around: () => AroundArea | undefined;
  dpc?: DpcRadar;
}

async function byDeadline<T>(picture: Promise<T>, deadline: number) {
  let timer: NodeJS.Timeout | undefined;
  const cutoff = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([picture, cutoff]).finally(() => clearTimeout(timer));
}

export class RadarService {
  private readonly feed = feedOf("radar-de");
  private capabilities: { at: number; frames: RadarFramesResponse } | undefined;
  /** DWD's frames as DWD sends them. */
  private readonly images = new Map<string, CachedImage>();
  /** The frames with other products drawn in: with the national ones, OPERA, or all. */
  private readonly composites = {
    foreign: new Map<string, CachedImage>(),
    opera: new Map<string, CachedImage>(),
    all: new Map<string, CachedImage>(),
  };
  /** The images around the measured frames, separate for clients crediting Radar-DPC. */
  private arounds = new Map<string, CachedImage>();
  private withDpc = new Map<string, CachedImage>();
  /** … and around every forecast frame: nothing measured. */
  private unmeasured: { area: AroundArea; body: Promise<Buffer> } | undefined;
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
  private readonly opera: Europe | undefined;
  /** The images' place around DWD's, as the last frame list has it: the region can grow. */
  private area: AroundArea | undefined;
  private lookup: Lookup | undefined;
  private readonly drawing = new Lane();

  constructor(
    userAgent: string,
    fetchImpl: typeof fetch = globalThis.fetch,
    foreign?: { radar: ForeignRadar; outlines: RadarOutlines },
    opera?: Europe,
  ) {
    this.userAgent = userAgent;
    this.fetchImpl = fetchImpl;
    this.foreign = foreign;
    this.opera = opera;
    this.area = opera?.around();
    // the grids and the pixel lookup (~30 MB) only while someone looks at the radar
    if (foreign || opera) setInterval(() => this.trim(), 60_000).unref();
  }

  /** Only maps reaching south of DWD's image can show the additional rain. */
  private get dpc() {
    return this.area && this.area.hole.y1 < this.area.height ? this.opera?.dpc : undefined;
  }

  feeds(): Feed[] {
    return this.onDemand().map((f) => f.feed);
  }

  /** Each product, and how to ask it for its newest picture (feeds.ts `askIdle`). */
  onDemand(): OnDemand[] {
    const newest = async () => {
      const { now } = await this.frames();
      await this.download(frameTime(now));
    };
    return [
      { feed: this.feed, ask: newest },
      ...(this.foreign?.radar.onDemand() ?? []),
      ...(this.opera?.radar.onDemand() ?? []),
      ...(this.dpc?.onDemand() ?? []),
    ];
  }

  /** Drops what only making frames needs when nobody has looked at the radar for a while. */
  trim(): void {
    if (Date.now() - this.usedAt < WARM_WHILE_USED_MS) return;
    this.lookup = undefined;
    this.foreign?.radar.clear();
    this.opera?.radar.clear();
    this.opera?.dpc?.clear();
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
      this.feed.fail(err);
      console.warn(`radar: ${(err as Error).message}`);
      // DWD's map server has short outages: the last list (up to two hours old: its frames
      // are still in the product's window) beats an empty overlay
      if (this.capabilities && now - this.capabilities.at < 2 * 3600_000)
        return this.capabilities.frames;
      throw err;
    }
    this.placeAround();
    const frames = radarFrames(end, this.area);
    this.capabilities = { at: now, frames };
    this.end = end;
    return frames;
  }

  /** The area around DWD's for today's region; images made for another one are dropped. */
  private placeAround(): void {
    const area = this.opera?.around();
    if (area?.bounds.join() === this.area?.bounds.join()) return;
    this.area = area;
    // (a new map: an image still being made for the old area ends up in the old one)
    this.arounds = new Map();
    this.withDpc = new Map();
  }

  /**
   * Starts fetching the frames that aren't cached yet, in the background: by the time someone
   * plays the animation, most are there. Only while the radar is being looked at.
   */
  warm(): void {
    this.usedAt = Date.now();
    const frames = this.capabilities?.frames.frames ?? [];
    // (with every product that is on: older Android builds that don't ask for them get DWD's
    // frames, made on the way anyway)
    for (const f of [...frames].reverse()) {
      void this.image(f.id, false, true, true).catch(() => {});
      if (!f.forecast) void this.around(f.id, false, true).catch(() => {});
    }
  }

  /**
   * `foreign`, `opera`: with the national products, OPERA's composite drawn in (for a client
   * that credits them).
   */
  async image(id: string, used = true, foreign = false, opera = false): Promise<RadarImage> {
    if (used) this.usedAt = Date.now();
    await this.frames();
    const frame = frameInWindow(id, this.end);
    if (!frame) return { status: "unknown-frame" };
    if (used) {
      // (also when it is already queued to be fetched ahead: this request joins that download)
      this.asked.set(frame.time, Date.now());
      this.dispatch();
    }
    const extras = {
      foreign: foreign && this.foreign !== undefined,
      opera: opera && this.opera !== undefined,
    };
    if (!extras.foreign && !extras.opera) return this.dwd(id, frame, used);
    return this.composite(id, frame, extras, used);
  }

  /**
   * The image around a frame's (radar/area.ts `aroundArea`): OPERA's rain, grey where nothing is
   * measured. Id "forecast": the one around every forecast frame.
   */
  async around(id: string, used = true, creditDpc = false): Promise<RadarImage> {
    if (used) this.usedAt = Date.now();
    if (id === "forecast" && this.area)
      return { status: "ok", body: await this.greyAround(this.area) };
    await this.frames();
    const area = this.area;
    if (!area) return { status: "unknown-frame" };
    const frame = frameInWindow(id, this.end);
    if (!frame) return { status: "unknown-frame" };
    if (frame.forecast) return { status: "ok", body: await this.greyAround(area) };
    return this.measuredAround(id, frame, area, used, creditDpc ? this.dpc : undefined);
  }

  private greyAround(area: AroundArea): Promise<Buffer> {
    if (this.unmeasured?.area !== area) this.unmeasured = { area, body: drawAround(area) };
    return this.unmeasured.body;
  }

  private measuredAround(
    id: string,
    frame: { time: string; forecast: boolean },
    area: AroundArea,
    used: boolean,
    dpc: DpcRadar | undefined,
    fresh = false,
    since?: number,
  ): Promise<RadarImage> {
    const make = async (): Promise<Made> => {
      const start = Date.now();
      const italy = dpc?.picture(Date.parse(frame.time));
      const rain = await this.europe(frame, area, start + FOREIGN_DEADLINE_MS);
      // A file that arrived while OPERA was loading can already go in this image.
      const sri = italy && (await byDeadline(italy, start + DPC_DEADLINE_MS));
      const lateItaly = italy && !sri ? italy.then((p) => !!p.grid) : undefined;
      for (const late of [rain.late, lateItaly]) {
        void late
          ?.then((brought) => {
            if (brought) return this.measuredAround(id, frame, area, false, dpc, true, Date.now());
          })
          .catch(() => {});
      }
      if (rain.pixels && sri?.grid) await fillDpc(area, rain.pixels, sri.grid);
      const body = rain.pixels ? await drawAround(area, rain.pixels) : await this.greyAround(area);
      const final = rain.complete && (!dpc || !!sri?.complete);
      return { image: { status: "ok", body }, final, partial: !final };
    };
    return this.cached(
      dpc ? this.withDpc : this.arounds,
      `around:${dpc ? "dpc" : "opera"}:${area.bounds}:${id}`,
      id,
      frame,
      used,
      make,
      true,
      fresh,
      since,
    );
  }

  /** OPERA's rain for a frame, left out at the deadline (`late`: true once it came after all). */
  private async europe(
    frame: { time: string; forecast: boolean },
    area: Area,
    deadline: number,
  ): Promise<OperaPicture & { late?: Promise<boolean> }> {
    if (frame.forecast || !this.opera) return { complete: true };
    const picture = this.opera.radar
      .picture(Date.parse(frame.time), area)
      .catch((err: unknown): OperaPicture => {
        console.warn(`radar: OPERA ${frame.time}: ${(err as Error).message}`);
        return { complete: false };
      });
    const got = await byDeadline(picture, Math.max(deadline, Date.now() + READ_MS));
    return got ?? { complete: false, late: picture.then((p) => p.pixels !== undefined) };
  }

  /** The other products of a frame, each left out when it isn't there by the deadline. */
  private async layers(
    frame: { time: string; forecast: boolean },
    extras: Extras,
    deadline: number,
  ): Promise<ForeignResult> {
    const national =
      extras.foreign && this.foreign
        ? this.foreign.radar.layers(Date.parse(frame.time), frame.forecast, deadline)
        : Promise.resolve<ForeignResult>({ complete: true });
    if (!extras.opera) return national;
    const [layers, { pixels, complete, late }] = await Promise.all([
      national,
      this.europe(frame, DWD_AREA, deadline),
    ]);
    const all = [...(layers.late ?? []), ...(late ? [late] : [])];
    return {
      ...layers,
      opera: pixels ? { pixels } : {},
      complete: layers.complete && complete,
      ...(all.length ? { late: all } : {}),
    };
  }

  /**
   * `fresh`: made again now, whatever is cached (once a product came in late, at
   * `since`: not if a frame with all of them was made after that).
   */
  private composite(
    id: string,
    frame: { time: string; forecast: boolean },
    extras: Extras,
    used: boolean,
    fresh = false,
    since?: number,
  ) {
    const kind = extras.foreign ? (extras.opera ? "all" : "foreign") : "opera";
    const make = () => this.render(id, frame, extras);
    const cache = this.composites[kind];
    return this.cached(cache, `${kind}:${id}`, id, frame, used, make, true, fresh, since);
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
   * DWD's image of the frame with the other products drawn in. Not final when one of them
   * didn't answer, or not within FOREIGN_DEADLINE_MS (then the frame is made again as soon as
   * they are there). A failed composite serves DWD's image as it is.
   */
  private async render(
    id: string,
    frame: { time: string; forecast: boolean },
    extras: Extras,
  ): Promise<Made> {
    const deadline = Date.now() + FOREIGN_DEADLINE_MS;
    // each product left out at the deadline (ForeignRadar.layers, europe), or all of them if
    // layers() itself doesn't answer by then (a safety net)
    const pending = this.layers(frame, extras, deadline);
    pending.catch(() => {});
    // (not a stale DWD forecast: the composite is kept as new for 5 minutes)
    const image = await this.dwd(id, frame, true, false);
    const dwdAt = Date.now();
    if (image.status !== "ok") return { image, final: false };
    let timer: NodeJS.Timeout | undefined;
    let layers = await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, deadline + 500 - Date.now()));
      }),
    ]).finally(() => clearTimeout(timer));
    if (!layers) {
      // too slow: DWD's frame now, the composite once the other products are there
      // (only when they brought something: else the next request tries, not a loop)
      void pending
        .then((late) => {
          if (!late.ch && !late.at && !late.opera?.pixels) return;
          return this.composite(id, frame, extras, false, true, Date.now());
        })
        .catch(() => {});
      return { image, final: false, partial: true };
    }
    // DWD's image came after the deadline: what came meanwhile is drawn in too (from memory)
    if (layers.late && dwdAt > deadline) {
      const now = await this.layers(frame, extras, Date.now()).catch(() => undefined);
      if (now) layers = now;
    }
    // each product that comes later still: the frame made again with it
    for (const late of layers.late ?? [])
      void late
        .then((brought) => {
          if (brought) return this.composite(id, frame, extras, false, true, Date.now());
        })
        .catch(() => {});
    const final = !frame.forecast && layers.complete;
    const partial = !layers.complete;
    const drawn = layers;
    try {
      // one frame at a time (~17 MB of buffers each), in steps of a few ms
      const body = await this.drawing.run(async () => {
        await breathe();
        const rgba = decodePng(image.body);
        await breathe();
        if (this.lookup?.width !== rgba.width || this.lookup.height !== rgba.height)
          this.lookup = buildLookup(
            rgba.width,
            rgba.height,
            DWD_AREA.bounds,
            this.foreign?.outlines ?? {},
          );
        const changed = composite(rgba, this.lookup, drawn);
        await breathe();
        return changed ? encodePngAsync(rgba) : image.body;
      });
      return { image: { status: "ok", body }, final, partial };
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
      if (!res.ok || !type.startsWith("image/png"))
        throw new Error(`radar image: HTTP ${res.status} ${type}`);
      const body = Buffer.from(await res.arrayBuffer());
      this.feed.ok(1, { dataAt: this.end - NOWCAST_MS });
      return { status: "ok", body };
    } catch (err) {
      this.feed.fail(err);
      return { status: "error" };
    } finally {
      this.active -= 1;
      this.dispatch();
    }
  }
}
