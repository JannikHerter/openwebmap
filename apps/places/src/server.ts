import type { IncomingMessage, ServerResponse } from "node:http";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import type {
  AirQuality,
  AirStationsResponse,
  FeedStatus,
  FeedsResponse,
  ImagerySourcesResponse,
  StreetPictureResponse,
  StreetViewpointsResponse,
} from "@openwebmap/shared";
import { distanceM } from "@openwebmap/shared/geo";
import { clientKey, isPrivateAddress } from "@openwebmap/shared/limits";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import type { AirGradient } from "./air/airgradient.ts";
import type { AirQualityStore } from "./air/uba.ts";
import type { AndroidReleases } from "./android-release.ts";
import type { ChargingStore } from "./charging/store.ts";
import type { FacilityStore } from "./facilities/store.ts";
import { type ComplaintLog, validateComplaint } from "./fuel/complaints.ts";
import type { FuelStore } from "./fuel/store.ts";
import {
  IMAGERY_MAX_ZOOM,
  IMAGERY_MIN_ZOOM,
  ORTHO_MIN_ZOOM,
  OVERVIEW_SOURCE,
  publicInfo,
  type ResolvedSource,
  sourcesInView,
  tileLayers,
  WORLDCOVER,
} from "./imagery.ts";
import type { TileCache } from "./imagery-cache.ts";
import { defaultLimits, type RateLimiter } from "./limits.ts";
import { type CorridorKind, layoutTag, type OfflineCorridors } from "./offline-corridor.ts";
import type { OfflineFiles } from "./offline-files.ts";

export { clientKey, isPrivateAddress };

import type { LiveShares } from "./live.ts";
import { getMedia, type MediaDeps, type MediaQuery, takeFollowUp } from "./media.ts";
import { createOsmNote, type NoteLimiter, noteLinks, validateNote } from "./notes.ts";
import type { OccupancyStore } from "./occupancy/store.ts";
import type { ParkingStore } from "./parking.ts";
import { parsePlaceLink, previewPage, previewZoom } from "./preview/page.ts";
import { type LinkPreviews, PreviewBusy } from "./preview/service.ts";
import { allowedSource, type ImageCache, proxyUrl, UpstreamBusy, verify } from "./proxy.ts";
import { RADAR_FOREIGN_SOURCES, RADAR_OPERA_SOURCE, type RadarService } from "./radar.ts";
import { inRegion, servedCountries } from "./region.ts";
import {
  isReviewId,
  type ReviewMirror,
  type ReviewQuery,
  Reviews,
  submitToMangrove,
  validateReviewJwt,
} from "./reviews.ts";
import { parseWikipediaTag } from "./sources.ts";
import { StreetPictures, validRef } from "./street.ts";
import { StreetTiles } from "./street-tiles.ts";
import { WARNING_SOURCES, type WarningStore } from "./weather/dwd.ts";
import type { ForecastService } from "./weather/mosmix.ts";
import { isWeatherMapField, type WeatherMap } from "./weather/weather-map.ts";

const num = (v: string | undefined) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : undefined;
};

/**
 * A card can ask for confirmed content while a Commons search is still running. Its ordinary
 * GET then joins that same lookup or reads the completed cache entry.
 */
const wantsEarly = (c: Context) =>
  c.req.header("Prefer") === "respond-async" && c.req.query("brief") !== "1";

function mediaQuery(q: Record<string, string>): MediaQuery {
  const lat = num(q.lat);
  const lon = num(q.lon);
  return {
    ...(lat !== undefined ? { lat } : {}),
    ...(lon !== undefined ? { lon } : {}),
    ...(q.wikidata ? { wikidata: q.wikidata } : {}),
    ...(q.wikipedia ? { wikipedia: q.wikipedia } : {}),
    ...(q.image ? { image: q.image } : {}),
    ...(q.commons ? { commons: q.commons } : {}),
    ...(q.panoramax ? { panoramax: q.panoramax.slice(0, 200) } : {}),
    ...(q.name?.trim() ? { name: q.name.trim().slice(0, 100) } : {}),
    lang: /^[a-z]{2}$/.test(q.lang ?? "") ? (q.lang as string) : "en",
    ...(q.brief === "1" ? { brief: true } : {}),
  };
}

export interface ImageryDeps {
  sources: ResolvedSource[];
  tiles: Pick<TileCache, "get" | "getStacked">;
  /** Earlier years (HISTORIC_SOURCES), by year. */
  history?: Map<number, ResolvedSource>;
}

/** Loopback, private and link-local IPv4/IPv6 (Docker networks, a LAN reverse proxy). */
function remoteOf(c: { env?: unknown }): string | undefined {
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming
    ?.socket?.remoteAddress;
}

/** For answers that are JSON text already. */
const JSON_TYPE = { "content-type": "application/json" };

/** A 1 × 1 transparent PNG. */
const EMPTY_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (ch) => ch.charCodeAt(0),
);

/**
 * An outside service failed: one line in the log (no client data), so operators see outages.
 * Returns undefined for use in `.catch()`.
 */
function logUpstream(what: string, err: unknown): undefined {
  console.warn(`${what}: ${(err as Error)?.message ?? String(err)}`);
  return undefined;
}

/** `https://host` from the gateway's forwarding headers, when they look like a host. */
export function requestOrigin(
  proto: string | undefined,
  host: string | undefined,
): string | undefined {
  if (!host || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return undefined;
  return `${proto === "http" ? "http" : "https"}://${host}`;
}

/** The address language our geocoder knows that the fetcher asks for first; else local names. */
export function previewLang(acceptLanguage: string | undefined): string | undefined {
  for (const part of (acceptLanguage ?? "").split(",")) {
    const lang = part.trim().slice(0, 2).toLowerCase();
    if (["en", "de", "nl", "fr"].includes(lang)) return lang;
  }
  return undefined;
}

export function createApp(
  deps: MediaDeps & {
    images: ImageCache;
    imagery?: ImageryDeps;
    charging?: ChargingStore;
    parking?: ParkingStore;
    facilities?: Pick<FacilityStore, "nearby" | "paris">;
    /** How busy other places are, from their operators' open counts. */
    occupancy?: Pick<OccupancyStore, "snapshot">;
    /** Fuel prices: official caps (BE, LU) and station prices (ES, FR, IT, PT; DE: MTS-K). */
    fuel?: Pick<FuelStore, "inBbox" | "sourceOf">;
    /** "Wrong data" reports about the stations' MTS-K data (§ 7 MTSKraftV). */
    fuelComplaints?: { log: Pick<ComplaintLog, "add">; limiter: NoteLimiter };
    warnings?: WarningStore;
    /** Point forecasts (DWD MOSMIX, MET Norway); without it /v1/forecast answers 404. */
    forecast?: Pick<ForecastService, "at">;
    notes?: {
      limiter: NoteLimiter;
      /** Notes with a link count here too, at a lower limit (spam wants links). */
      linkLimiter: NoteLimiter;
      osmApi: string;
      fetch?: typeof fetch;
    };
    /** Writing reviews (Mangrove); without it POST /v1/reviews answers 503. */
    reviewWrites?: { limiter: NoteLimiter; fetch?: typeof fetch };
    /** A copy of the region's reviews; without it each place card searches Mangrove. */
    reviewMirror?: ReviewMirror;
    radar?: RadarService;
    /** Wind and temperature on the map; without it `/v1/weather-map` answers 503. */
    weatherMap?: Pick<WeatherMap, "hours" | "picture">;
    /** The newest Android app release; without it /v1/android/latest answers 404. */
    android?: Pick<AndroidReleases, "latest" | "releasesPage">;
    /** Air quality providers (one per country); the nearest station wins. */
    air?: Array<Pick<AirQualityStore, "at" | "recent">>;
    eea?: Pick<AirQualityStore, "at" | "recent">;
    sensors?: Pick<AirGradient, "recent">;
    national?: Pick<AirQualityStore, "at" | "recent">;
    live?: { shares: LiveShares; limiter: NoteLimiter };
    /** Per-client limits on the endpoints that can make us call other services. */
    limits?: { lookups: RateLimiter; tiles: RateLimiter; charging: RateLimiter };
    /** How the feeds are doing that are on (feeds.ts), for `/v1/sources`. */
    feeds?: () => FeedStatus[];
    /** The Android app's offline region files that are recipes (offline-files.ts). */
    offline?: Pick<OfflineFiles, "regions" | "serve" | "head" | "serveRecipe">;
    /** The area around a route for the Android app (offline-corridor.ts); needs `offline`. */
    corridors?: Pick<OfflineCorridors, "info" | "file">;
    /** Shared place links' previews in messengers; without it /v1/preview/* answers 404. */
    previews?: Pick<LinkPreviews, "address" | "image">;
    /**
     * The site's address for the previews' absolute URLs (`https://openwebmap.org`); without
     * it, the one the gateway was asked for (X-Forwarded-Proto and -Host).
     */
    publicOrigin?: string;
  },
): Hono {
  const app = new Hono();
  const limits = deps.limits ?? defaultLimits();
  const limited =
    (limiter: RateLimiter): MiddlewareHandler =>
    async (c, next) => {
      if (!limiter.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
        return c.json({ error: "too many requests, try later" }, 429, { "retry-after": "10" });
      await next();
    };
  // Writes only from our own pages: another site could otherwise make its visitors' browsers
  // post notes or start shares (a text/plain POST needs no CORS preflight). Browsers say
  // where a request comes from (Sec-Fetch-Site); JSON is required, which a plain form or
  // no-cors fetch can't send.
  for (const path of [
    "/v1/notes",
    "/v1/reviews",
    "/v1/reviews/summary",
    "/v1/live",
    "/v1/live/*",
    "/v1/fuel/complaints",
  ])
    app.use(path, async (c, next) => {
      if (c.req.method === "GET" || c.req.method === "HEAD") return next();
      const site = c.req.header("sec-fetch-site");
      if (site && site !== "same-origin" && site !== "none")
        return c.json({ error: "cross-site request" }, 403);
      const type = c.req.header("content-type") ?? "";
      if (c.req.method !== "DELETE" && !type.startsWith("application/json"))
        return c.json({ error: "JSON expected" }, 415);
      await next();
    });
  // bodies are read before they're checked: cap them first (the gateway does too)
  for (const path of [
    "/v1/notes",
    "/v1/reviews",
    "/v1/reviews/summary",
    "/v1/live",
    "/v1/live/*",
    "/v1/fuel/complaints",
  ])
    app.use(
      path,
      bodyLimit({
        maxSize: 16 * 1024,
        onError: (c) => c.json({ error: "request too large" }, 413),
      }),
    );
  // A card that got an early answer (202) asks once more for the rest. That joins the lookup
  // the first request already paid for.
  const limitedLookups = limited(limits.lookups);
  app.use("/v1/media", (c, next) =>
    !wantsEarly(c) && takeFollowUp(mediaQuery(c.req.query())) ? next() : limitedLookups(c, next),
  );
  for (const path of [
    "/v1/reviews",
    "/v1/reviews/summary",
    "/v1/reviews/original/*",
    "/v1/street",
    "/v1/street/viewpoints",
    "/v1/street/:collection/:id",
    "/v1/parking",
    "/v1/forecast",
  ])
    app.use(path, limitedLookups);
  app.use("/v1/charging/along", limited(limits.charging));
  for (const path of [
    // (not `/v1/imagery/:z/*`: it matches /v1/imagery/sources too, and a client out of tiles
    // then loses the credit line the publishers' licences ask for)
    "/v1/imagery/:z{[0-9]+}/*",
    "/v1/imagery/history/*",
    "/v1/radar/:frame/*",
    "/v1/weather-map/*",
    "/v1/image/*",
    "/v1/street/tiles/*",
    "/v1/street/:collection/:id/tiles/*",
  ])
    app.use(path, limited(limits.tiles));
  app.use("/v1/media", compress());
  app.use("/v1/charging", compress());
  app.use("/v1/charging/along", compress());
  app.use("/v1/parking", compress());
  app.use("/v1/facilities", compress());
  app.use("/v1/facilities/paris", limitedLookups, compress());
  app.use("/v1/occupancy", compress());
  app.use("/v1/fuel", compress());
  app.use("/v1/warnings", compress());
  app.use("/v1/warnings/*", compress());
  app.use("/v1/forecast", compress());
  app.use("/v1/weather-map", compress());
  app.use("/v1/imagery/sources", compress());
  app.use("/v1/street/*", compress());
  const street = new StreetPictures({ ...deps, warm: (src) => deps.images.warm(src) });
  const streetTiles = new StreetTiles(deps.userAgent);
  const reviews = new Reviews(deps.userAgent, deps.fetchJson, deps.reviewMirror, (src) =>
    proxyUrl(deps.publicPrefix, deps.secret, src),
  );
  app.use("/v1/reviews", compress());

  app.get("/health", (c) => c.json({ ok: true }));

  // How each feed is doing (feeds.ts): the monitor reports the ones that are too old
  app.get("/v1/sources", (c) => c.json<FeedsResponse>({ sources: deps.feeds?.() ?? [] }));

  /**
   * The page a messenger reads for a shared place link (preview/page.ts): the gateway sends
   * link-preview fetchers of `/?place=…` here, with the link's query.
   */
  app.get("/v1/preview/page", async (c) => {
    const link = parsePlaceLink(new URL(c.req.url).searchParams);
    if (!deps.previews || !link) return c.text("Not found", 404);
    const origin =
      deps.publicOrigin ??
      requestOrigin(
        c.req.header("x-forwarded-proto"),
        c.req.header("x-forwarded-host") ?? c.req.header("host"),
      );
    if (!origin) return c.text("Not found", 404);
    const address = await deps.previews.address(link, previewLang(c.req.header("accept-language")));
    const html = previewPage({
      link,
      address,
      zoom: previewZoom(link, address),
      origin,
      prefix: deps.publicPrefix,
    });
    return c.html(html);
  });

  /** The map image of a place's link preview: `?lon=&lat=&z=&name=`. */
  app.get("/v1/preview/map.png", limited(limits.lookups), async (c) => {
    const lon = num(c.req.query("lon"));
    const lat = num(c.req.query("lat"));
    const z = num(c.req.query("z")) ?? 16;
    const name = (c.req.query("name") ?? "").slice(0, 120) || undefined;
    if (!deps.previews) return c.text("Not found", 404);
    if (lon === undefined || lat === undefined || Math.abs(lon) > 180 || Math.abs(lat) > 85)
      return c.json({ error: "lon and lat required" }, 400);
    try {
      const png = await deps.previews.image(lon, lat, z, name, c.req.raw.signal);
      return c.body(new Uint8Array(png), 200, {
        "content-type": "image/png",
        "cache-control": "public, max-age=86400",
      });
    } catch (err) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      if (err instanceof PreviewBusy)
        return c.json({ error: "busy, try later" }, 503, { "retry-after": "5" });
      logUpstream("preview image", err);
      return c.json({ error: "no map here" }, 404);
    }
  });

  /**
   * A region file of the Android app that is assembled from the main archives (ADR 0018): the
   * gateway asks here for /tiles/offline/<file> when there is only its recipe. Written to the
   * response directly (Range, HEAD), as a file server would.
   */
  if (deps.offline) {
    const offline = deps.offline;
    app.get("/v1/offline/regions.json", async (c) => {
      const list = await offline.regions(c.req.query("layout") ?? "").catch(() => null);
      if (!list) return c.text("Not found", 404);
      return c.json(list, 200, { "cache-control": "no-cache" });
    });
    app.get("/v1/offline/:name", async (c) => {
      const env = c.env as { incoming?: IncomingMessage; outgoing?: ServerResponse } | undefined;
      if (!env?.incoming || !env.outgoing) return c.text("Not found", 404);
      // HEAD: Hono answers it from this handler's response and writes that itself, so the
      // file's headers are returned, not written (headers written twice end in
      // ERR_HTTP_HEADERS_SENT and a destroyed connection)
      if (env.incoming.method === "HEAD") {
        const { status, headers } = await offline.head(c.req.param("name"), env.incoming);
        return new Response(null, { status, headers });
      }
      const withLayout = c.req.query("layout") === "1";
      await offline.serve(c.req.param("name"), env.incoming, env.outgoing, withLayout);
      return RESPONSE_ALREADY_SENT;
    });

    /**
     * The area around a route (offline-corridor.ts): `<cells>.json` says what it is made of
     * now (its build and sizes); `<built>/<cells>.pmtiles` and `.routing.tar.gz` are its files.
     */
    const corridors = deps.corridors;
    if (corridors) {
      app.get("/v1/offline/corridor/:file", limited(limits.lookups), async (c) => {
        const m = /^([0-9a-z-]+)\.json$/.exec(c.req.param("file"));
        const info = m ? await corridors.info(m[1] as string, c.req.query("layout") === "1") : null;
        // (another build tomorrow: never from a cache)
        if (!info) return c.json({ error: "no such area" }, 404, { "cache-control": "no-cache" });
        return c.json(info, 200, { "cache-control": "no-cache" });
      });
      app.get("/v1/offline/corridor/:built/:file", async (c) => {
        const env = c.env as { incoming?: IncomingMessage; outgoing?: ServerResponse } | undefined;
        const m = /^([0-9a-z-]+)\.(pmtiles|routing\.tar\.gz)$/.exec(c.req.param("file"));
        const built = c.req.param("built");
        if (!env?.incoming || !env.outgoing || !m || !/^[0-9a-f]{16}$/.test(built))
          return c.text("Not found", 404);
        const [, cells, kind] = m as unknown as [string, string, CorridorKind];
        const recipe = await corridors.file(built, cells, kind).catch((e: Error) => {
          logUpstream("offline corridor", e);
          return null;
        });
        if (!recipe) return c.text("Not found", 404);
        const name = `${cells}.${built}.${kind}`;
        const tag = c.req.query("layout") === "1" && layoutTag(name, recipe);
        if (env.incoming.method === "HEAD") {
          const { status, headers } = await offline.head(name, env.incoming, recipe);
          if (tag) headers["X-Corridor-Layout"] = tag;
          return new Response(null, { status, headers });
        }
        if (tag) env.outgoing.setHeader("X-Corridor-Layout", tag);
        await offline.serveRecipe(name, recipe, env.incoming, env.outgoing);
        return RESPONSE_ALREADY_SENT;
      });
    }
  }

  /**
   * The web app's "download the Android app" link: a redirect to the newest release's APK
   * on GitHub, or to the releases page while none is known.
   */
  app.get("/v1/android/latest", async (c) => {
    if (!deps.android) return c.json({ error: "not configured" }, 404);
    const release = await deps.android.latest();
    // short, so a new release is offered soon after the hourly lookup sees it
    c.header("cache-control", "public, max-age=300");
    return c.redirect(release?.url ?? deps.android.releasesPage, 302);
  });

  /**
   * The same release for the Android app's update check (docs/android.md#updates): its
   * version (`0.5.0`, from the tag) and the APK's address. 404 while no release is known.
   */
  app.get("/v1/android/release", async (c) => {
    if (!deps.android) return c.json({ error: "not configured" }, 404);
    const release = await deps.android.latest();
    c.header("cache-control", "public, max-age=300");
    if (!release) return c.json({ error: "no release known" }, 404);
    return c.json({ version: release.version, url: release.url });
  });

  /**
   * Photos + description for a place. Inputs are the place's OSM tags and position. `brief=1`:
   * for a list row (a thumbnail and one line; no street photos, no travel guide). `hero=small`
   * or `full`: the size of the first photo the card shows (fetched ahead).
   */
  app.get("/v1/media", async (c) => {
    const q = c.req.query();
    let media: Awaited<ReturnType<typeof getMedia>>;
    try {
      media = await getMedia(mediaQuery(q), deps, wantsEarly(c));
    } catch (err) {
      logUpstream("media", err);
      return c.json({ photos: [] }, 503);
    }
    // the card's first photo, in the size it shows (`hero`): fetched from Wikimedia/Panoramax
    // now, while the answer travels to the browser, not after the browser asks for it
    const first = media.photos[0];
    const hero =
      q.hero === "small"
        ? (first?.smallUrl ?? first?.url)
        : q.hero === "full"
          ? first?.url
          : undefined;
    const heroSrc = hero && new URL(hero, "http://x").searchParams.get("src");
    if (heroSrc && allowedSource(heroSrc)) deps.images.warm(heroSrc);
    if (media.pending) return c.json(media, 202, { "cache-control": "no-store" });
    // (one that lacks a source that didn't answer: not kept anywhere, asked again)
    // (one whose search was skipped: the browser keeps it a few minutes, not the hour the
    // service keeps it on top)
    c.header(
      "cache-control",
      media.incomplete
        ? "no-store"
        : media.skipped
          ? "public, max-age=300"
          : "public, max-age=3600",
    );
    return c.json(media);
  });

  /**
   * The publishers a client can credit (`?sources=ndw,chargy,…`). Without the parameter only
   * those clients built before BFE knew: an older Android build would credit a Swiss site
   * as "Source: bfe" instead of the author, title and link BFE's terms ask for.
   */
  const chargingSources = (q: string | undefined) =>
    new Set((q ?? "ndw,chargy,ocpdb,bnetza").split(","));

  /**
   * Live EV charging availability (NL: NDW DOT-NL, LU: Chargy, DE: OCPDB, CH and LI: BFE, …) in a
   * bbox `?bbox=w,s,e,n` — at most 0.25 square degrees (a city), so it's no bulk download.
   * `?sources=`: see `chargingSources`.
   */
  app.get("/v1/charging", (c) => {
    const [w, s, e, n] = (c.req.query("bbox") ?? "").split(",").map(Number);
    if ([w, s, e, n].some((v) => v === undefined || !Number.isFinite(v)))
      return c.json({ error: "bbox=w,s,e,n required" }, 400);
    const [W, S, E, N] = [w, s, e, n] as [number, number, number, number];
    if (E <= W || N <= S || (E - W) * (N - S) > 0.25)
      return c.json({ error: "bbox too large" }, 400);
    if (!deps.charging) return c.json({ locations: [], fetched: {} });
    c.header("cache-control", "public, max-age=60");
    // the EV planner wants fast chargers only (`minKw=50`)
    const minKw = Math.max(0, Math.min(400, Number(c.req.query("minKw") ?? 0) || 0));
    // Both halves of a wide search keep the sites nearest the original centre.
    const [x, y] = (c.req.query("near") ?? "").split(",").map(num);
    const near =
      x !== undefined && y !== undefined && x >= W && x <= E && y >= S && y <= N
        ? ([x, y] as const)
        : undefined;
    const sources = chargingSources(c.req.query("sources"));
    return c.body(deps.charging.inBboxJson(W, S, E, N, 500, minKw, sources, near), 200, JSON_TYPE);
  });

  /**
   * Fast chargers along a stretch of a route, for the EV planner: `line` is an encoded
   * polyline (precision 5) of up to ~300 km, `within` metres from it (at most 5 km).
   * `?sources=` as for `/v1/charging`.
   */
  app.get("/v1/charging/along", (c) => {
    const encoded = c.req.query("line") ?? "";
    if (!encoded || encoded.length > 8000)
      return c.json({ error: "line required (≤ 8000 chars)" }, 400);
    const line = decodePolyline(encoded, 5);
    if (
      line.length < 2 ||
      line.length > 2000 ||
      line.some(
        ([x, y]) =>
          !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90,
      )
    )
      return c.json({ error: "bad line" }, 400);
    let lengthM = 0;
    for (let i = 1; i < line.length; i++)
      lengthM += distanceM(line[i - 1] as [number, number], line[i] as [number, number]);
    if (lengthM > 300_000) return c.json({ error: "line too long" }, 400);
    const within = Math.max(100, Math.min(5000, Number(c.req.query("within") ?? 2000) || 2000));
    const minKw = Math.max(0, Math.min(400, Number(c.req.query("minKw") ?? 0) || 0));
    if (!deps.charging) return c.json({ locations: [], fetched: {} });
    c.header("cache-control", "public, max-age=60");
    const sources = chargingSources(c.req.query("sources"));
    return c.body(deps.charging.alongJson(line, within, minKw, 300, sources), 200, JSON_TYPE);
  });

  /**
   * How busy places are, from their operators' open counts: every venue in one answer, by OSM
   * object, so we don't learn which card asked. From memory: no feed is polled for it.
   */
  app.get("/v1/occupancy", (c) => {
    c.header("cache-control", "public, max-age=60");
    return c.json(deps.occupancy?.snapshot() ?? { venues: {} });
  });

  app.get("/v1/facilities", (c) => {
    const lon = num(c.req.query("lon")),
      lat = num(c.req.query("lat")),
      km = num(c.req.query("km"));
    if (
      lon === undefined ||
      lat === undefined ||
      km === undefined ||
      Math.abs(lon) > 180 ||
      Math.abs(lat) > 90 ||
      km <= 0 ||
      km > 25
    )
      return c.json({ error: "lon, lat and km (0–25) required" }, 400);
    c.header("cache-control", "public, max-age=300");
    return c.json(deps.facilities?.nearby([lon, lat], km) ?? []);
  });
  app.get("/v1/facilities/paris", (c) => {
    c.header("cache-control", "public, max-age=300");
    return c.json(deps.facilities?.paris() ?? []);
  });

  /** Live free spaces in car parks in a bbox of at most a city. */
  app.get("/v1/parking", async (c) => {
    // Wide Nearby searches use stored counts only. A separate parameter means an
    // older server rejects the request instead of fetching every Dutch site's count.
    const cached = c.req.query("cachedBbox");
    const [w, s, e, n] = (cached ?? c.req.query("bbox") ?? "").split(",").map(Number);
    if ([w, s, e, n].some((v) => v === undefined || !Number.isFinite(v)))
      return c.json({ error: "bbox=w,s,e,n required" }, 400);
    const [W, S, E, N] = [w, s, e, n] as [number, number, number, number];
    if (E <= W || N <= S || (E - W) * (N - S) > 0.25)
      return c.json({ error: "bbox too large" }, 400);
    if (!deps.parking) return c.json({ sites: [] });
    c.header("cache-control", "public, max-age=120");
    const result = await deps.parking.inBbox(W, S, E, N, cached !== undefined);
    // Older apps would present rider-only spaces as ordinary public parking.
    if (c.req.query("riders") !== "1")
      result.sites = result.sites.filter((s) => !s.standardSpacesFor);
    return c.json(result);
  });

  /**
   * How full a car park usually is per hour of the week, learnt from the operator's live
   * counts (`?id=rdw:…`, `mobidata-bw:…`, `gent:…`, `vdl:…` or `city:…`); 404 while too few days were counted.
   */
  app.get("/v1/parking/typical", (c) => {
    const id = c.req.query("id") ?? "";
    if (!/^(rdw|mobidata-bw|gent|vdl|city):[\w.-]{1,80}$/.test(id))
      return c.json({ error: "id required" }, 400);
    const typical = deps.parking?.typical(id);
    if (!typical) return c.json({ error: "not enough counts yet" }, 404);
    c.header("cache-control", "public, max-age=3600");
    return c.json(typical);
  });

  /**
   * From memory: MTS-K prices and national caps, plus open feeds for clients that
   * credit their publishers (`credits=1`). Local currencies and dated snapshots require
   * `currencies=1` too. Older clients would label all amounts as euros.
   */
  app.get("/v1/fuel", (c) => {
    const [w, s, e, n] = (c.req.query("bbox") ?? "").split(",").map(Number);
    if ([w, s, e, n].some((v) => v === undefined || !Number.isFinite(v)))
      return c.json({ error: "bbox=w,s,e,n required" }, 400);
    const [W, S, E, N] = [w, s, e, n] as [number, number, number, number];
    if (E <= W || N <= S || (E - W) * (N - S) > 0.25)
      return c.json({ error: "bbox too large" }, 400);
    if (!deps.fuel) return c.json({ stations: [], max: [] });
    c.header("cache-control", "public, max-age=120");
    return c.json(
      deps.fuel.inBbox(
        W,
        S,
        E,
        N,
        c.req.query("credits") === "1",
        c.req.query("currencies") === "1",
      ),
    );
  });

  /** "Wrong data" at a station: kept for MTS-K's weekly complaints upload (fuel/complaints.ts). */
  app.post("/v1/fuel/complaints", async (c) => {
    const { fuel, fuelComplaints } = deps;
    if (!fuel || !fuelComplaints) return c.json({ error: "complaints disabled" }, 503);
    let source: ReturnType<typeof fuel.sourceOf>;
    const input = validateComplaint(await c.req.json().catch(() => undefined), (id) => {
      source = fuel.sourceOf(id);
      return source !== undefined;
    });
    if (typeof input === "string" || !source) return c.json({ error: input }, 400);
    if (!fuelComplaints.limiter.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
      return c.json({ error: "too many reports, try later" }, 429);
    try {
      await fuelComplaints.log.add(input, source);
    } catch (err) {
      console.warn(`${new Date().toISOString()} fuel complaint not saved: ${String(err)}`);
      return c.json({ error: "not saved" }, 500);
    }
    return c.json({ ok: true });
  });

  /**
   * Official weather warnings (DWD, KNMI, GeoSphere, MeteoLux; elsewhere MeteoAlarm) at points:
   * `?points=lon,lat;lon,lat…` (≤ 200 points, e.g. a place or samples along a route). A client
   * names the publishers it can credit (`&sources=dwd,knmi,…`); one that names none is an app
   * from before GeoSphere and MeteoLux, which would show their warnings under DWD's credit:
   * it gets DWD's and KNMI's.
   */
  app.get("/v1/warnings", (c) => {
    const points = (c.req.query("points") ?? "")
      .split(";")
      .filter(Boolean)
      .map((pt) => pt.split(",").map(Number) as [number, number])
      .filter(
        ([x, y]) =>
          Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90,
      );
    if (!points.length || points.length > 200)
      return c.json({ error: "1–200 points required" }, 400);
    if (!deps.warnings) return c.json({ warnings: [], coverage: points.map(() => "none") });
    const credited = (c.req.query("sources") ?? "dwd,knmi").split(",");
    const res = deps.warnings.at(points, Date.now(), credited);
    // (MeteoAlarm's terms: at most ten minutes from its feeds to the user, five on average)
    c.header("cache-control", "public, max-age=60");
    return c.json({ ...res, warnings: res.warnings.filter((w) => credited.includes(w.source)) });
  });

  /**
   * The map layer: every warning with its simplified area, and the countries whose warnings
   * can't be shown (weather/map.ts). `&sources=`: the publishers the client credits. `&coast=1`:
   * it knows the gap `coast`.
   */
  const warningsMaps = new Map<string, { at: number; body: string }>();
  app.get("/v1/warnings/map", (c) => {
    if (!deps.warnings) return c.json({ error: "warnings disabled" }, 503);
    const asked = (c.req.query("sources") ?? "").split(",");
    const credited = WARNING_SOURCES.filter((s) => asked.includes(s));
    const coast = c.req.query("coast") === "1";
    const key = `${credited.join()} ${coast}`;
    let made = warningsMaps.get(key);
    if (!made || Date.now() - made.at > 30_000) {
      const map = deps.warnings.onMap(servedCountries(), credited, { coast });
      made = { at: Date.now(), body: JSON.stringify(map) };
      // Many possible subsets of publishers, usually only two or three in use.
      if (warningsMaps.size >= 16) warningsMaps.clear();
      warningsMaps.set(key, made);
    }
    // (short, as MeteoAlarm's ten minutes also count its poll and the client's own)
    return c.body(made.body, 200, {
      "content-type": "application/json",
      "cache-control": "public, max-age=30",
    });
  });

  /** Some of those warnings (`?id=…&id=…`) with their texts, and their areas as published. */
  app.get("/v1/warnings/areas", (c) => {
    const ids = c.req.queries("id") ?? [];
    if (!ids.length || ids.length > 50) return c.json({ error: "1–50 ids required" }, 400);
    if (!deps.warnings) return c.json({ error: "warnings disabled" }, 503);
    c.header("cache-control", "public, max-age=60");
    return c.json(deps.warnings.areasOf(ids));
  });

  /**
   * Weather forecast of the nearest DWD MOSMIX station, or MET Norway's where there is none:
   * `?lon=&lat=`. A client names the publishers it can credit (`&sources=dwd,metno`); one that
   * names none is an app that credits every forecast to DWD, so it gets only DWD's.
   */
  app.get("/v1/forecast", async (c) => {
    const lon = Number(c.req.query("lon"));
    const lat = Number(c.req.query("lat"));
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90)
      return c.json({ error: "lon and lat required" }, 400);
    if (!deps.forecast) return c.json({ error: "no forecast" }, 404);
    const forecast = await deps.forecast.at(lon, lat, {
      credit: (c.req.query("sources") ?? "dwd").split(","),
    });
    if (!forecast) return c.json({ error: "no forecast here" }, 404);
    // a new forecast comes every 6 hours (DWD) or hour (MET Norway)
    c.header("cache-control", "public, max-age=900");
    return c.json(forecast);
  });

  /** "Report a problem": creates an anonymous OSM note (ADR 0006). */
  app.post("/v1/notes", async (c) => {
    if (!deps.notes) return c.json({ error: "notes disabled" }, 503);
    const input = validateNote(await c.req.json().catch(() => undefined));
    if (typeof input === "string") return c.json({ error: input }, 400);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    // the general limit first: a note it refuses doesn't use up one of the few link notes
    if (!deps.notes.limiter.take(client))
      return c.json({ error: "too many notes, try later" }, 429);
    if (noteLinks(input.text) > 0 && !deps.notes.linkLimiter.take(client))
      return c.json({ error: "too many notes, try later" }, 429);
    try {
      const id = await createOsmNote(deps.notes.osmApi, input, deps.userAgent, deps.notes.fetch);
      // the dev API host serves its website too
      const site =
        deps.notes.osmApi === "https://api.openstreetmap.org"
          ? "https://www.openstreetmap.org"
          : deps.notes.osmApi;
      return c.json({ id, url: `${site}/note/${id}` });
    } catch (err) {
      console.warn(`${new Date().toISOString()} note failed: ${String(err)}`);
      return c.json({ error: "OpenStreetMap did not accept the note" }, 502);
    }
  });

  /** Signed image proxy (see proxy.ts). */
  /** Open reviews of a place (Mangrove): `?name=&lat=&lon=[&osm=node/123][&alt=][&wikipedia=][&city=]`. */
  app.get("/v1/reviews", async (c) => {
    const q = reviewQuery({
      name: c.req.query("name"),
      lat: c.req.query("lat"),
      lon: c.req.query("lon"),
      osm: c.req.query("osm"),
      alt: c.req.query("alt"),
      wikipedia: c.req.query("wikipedia"),
      city: c.req.query("city"),
    });
    if (!q) return c.json({ error: "name, lat and lon required" }, 400);
    try {
      const result = await reviews.forPlace(q);
      c.header("cache-control", "public, max-age=1800");
      return c.json(result);
    } catch (err) {
      logUpstream("reviews", err);
      return c.json({ error: "reviews unavailable" }, 502);
    }
  });

  /**
   * Ratings for a list of places (search results, nearby lists): `{ places: [{ name, lat, lon,
   * osm?, alt?, wikipedia?, city? }] }`, at most 50. Answered from the copy of the region's reviews only.
   */
  app.post("/v1/reviews/summary", async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as { places?: unknown } | undefined;
    if (!Array.isArray(body?.places) || body.places.length > 50)
      return c.json({ error: "places: a list of at most 50" }, 400);
    const qs = body.places.map((p) => reviewQuery((p ?? {}) as Record<string, unknown>));
    // not loaded yet (or turned off): no answer, rather than "none" a list would keep
    if (!deps.reviewMirror?.ready) return c.json({ error: "reviews not loaded yet" }, 503);
    const found = reviews.summaries(qs.filter((q): q is ReviewQuery => !!q));
    let i = 0;
    c.header("cache-control", "no-store");
    return c.json({ summaries: qs.map((q) => (q ? (found[i++] ?? null) : null)) });
  });

  /** A review as its author signed it, for the author's device to edit (`id`: PlaceReview's). */
  app.get("/v1/reviews/original/:id", async (c) => {
    const id = c.req.param("id");
    if (!isReviewId(id)) return c.json({ error: "bad id" }, 400);
    try {
      const original = await reviews.original(id);
      c.header("cache-control", "no-store");
      return original ? c.json(original) : c.json({ error: "no such review" }, 404);
    } catch (err) {
      logUpstream("review to edit", err);
      return c.json({ error: "reviews unavailable" }, 502);
    }
  });

  /**
   * Publishes a review the app signed on the device (Mangrove, CC BY 4.0), or the edit or the
   * deletion of one: checked here, then passed on, so browsers don't contact Mangrove. `{ jwt }`.
   */
  app.post("/v1/reviews", async (c) => {
    if (!deps.reviewWrites) return c.json({ error: "reviews disabled" }, 503);
    const body = (await c.req.json().catch(() => undefined)) as { jwt?: unknown } | undefined;
    const review = validateReviewJwt(body?.jwt);
    if (typeof review === "string") return c.json({ error: review }, 400);
    if (!deps.reviewWrites.limiter.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
      return c.json({ error: "too many reviews, try later" }, 429);
    try {
      await submitToMangrove(review, deps.userAgent, deps.reviewWrites.fetch);
      const gone = reviews.written(review);
      await Promise.all(gone.map((src) => deps.images.forget(src))).catch((err: unknown) =>
        logUpstream("review photo", err),
      );
      return c.json({ ok: true });
    } catch (err) {
      logUpstream("review submit", err);
      return c.json({ error: "Mangrove did not accept the review" }, 502);
    }
  });

  // Live location sharing: an end-to-end encrypted relay (ADR 0009). Never cached.
  const live = deps.live;
  if (live) {
    const bearer = (header: string | undefined) => /^Bearer (\S{20,80})$/.exec(header ?? "")?.[1];
    app.post("/v1/live", async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as { minutes?: unknown };
      const minutes = Number(body.minutes);
      if (!live.shares.validDuration(minutes)) return c.json({ error: "unknown duration" }, 400);
      if (!live.limiter.take(clientKey(c.req.header("x-client-ip"), remoteOf(c))))
        return c.json({ error: "too many shares, try later" }, 429);
      const created = live.shares.create(minutes);
      if (!created.ok) return c.json({ error: "cannot start sharing" }, created.status);
      return c.json(created.value, 201);
    });
    app.put("/v1/live/:id{[A-Za-z0-9_-]{16}}", async (c) => {
      const body = await c.req.json().catch(() => undefined);
      const result = live.shares.update(
        c.req.param("id"),
        bearer(c.req.header("authorization")),
        body,
      );
      return result.ok ? c.body(null, 204) : c.json({ error: "rejected" }, result.status);
    });
    app.get("/v1/live/:id{[A-Za-z0-9_-]{16}}", async (c) => {
      c.header("cache-control", "no-store");
      const id = c.req.param("id");
      const after = c.req.method === "GET" ? c.req.query("after") : undefined;
      if (after) await live.shares.waitForChange(id, after, c.req.raw.signal);
      // Re-read after waking: a newer position or a stop may have won the race.
      const snapshot = live.shares.get(id);
      if (!snapshot) return c.json({ error: "ended" }, 404);
      if (after && after === snapshot.version) return c.body(null, 204);
      return c.json(snapshot);
    });
    app.delete("/v1/live/:id{[A-Za-z0-9_-]{16}}", (c) => {
      const result = live.shares.stop(c.req.param("id"), bearer(c.req.header("authorization")));
      return result.ok ? c.body(null, 204) : c.json({ error: "rejected" }, result.status);
    });
  }

  // Older apps would credit every source but IRCEL to the Umweltbundesamt.
  const airProviders = (eea?: string, national?: string) => {
    const extra = national === "1" && deps.national ? deps.national : deps.eea;
    return eea === "1" && extra ? [...(deps.air ?? []), extra] : (deps.air ?? []);
  };

  /** Air quality at the nearest measuring station, or `{}` if none is close. */
  app.get("/v1/air", (c) => {
    const lat = num(c.req.query("lat"));
    const lon = num(c.req.query("lon"));
    if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180)
      return c.json({ error: "lat and lon required" }, 400);
    const air = airProviders(c.req.query("eea"), c.req.query("national"))
      .map((store) => store.at(lon, lat))
      .reduce<AirQuality | undefined>(
        (best, a) => (a && (!best || a.distanceM < best.distanceM) ? a : best),
        undefined,
      );
    c.header("cache-control", "public, max-age=600");
    return c.json(air ? { air } : {});
  });

  /** The hourly polls supply the map layer too. The whole region shares one cache entry. */
  app.get("/v1/air/stations", (c) => {
    const body: AirStationsResponse = {
      stations: airProviders(c.req.query("eea"), c.req.query("national")).flatMap((s) =>
        s.recent(),
      ),
    };
    if (c.req.query("sensors") === "1" && deps.sensors) body.sensors = deps.sensors.recent();
    if (body.sensors?.length || body.stations.some((s) => s.license === "CC BY-SA 4.0"))
      body.databaseLicense = "CC BY-SA 4.0";
    c.header("cache-control", "public, max-age=600");
    return c.json(body);
  });

  /** Rain radar frames (DWD): the last hour and the two-hour forecast. */
  app.get("/v1/radar/frames", async (c) => {
    if (!deps.radar) return c.json({ error: "radar disabled" }, 503);
    try {
      c.header("cache-control", "public, max-age=60");
      const frames = await deps.radar.frames();
      deps.radar.warm();
      return c.json(frames);
    } catch (err) {
      logUpstream("radar", err);
      return c.json({ error: "radar unavailable" }, 502);
    }
  });

  app.get("/v1/radar/:frame{[0-9]{12}}/image", async (c) => {
    if (!deps.radar) return c.text("radar disabled", 503);
    // the other products only for clients that credit them (older ones show DWD alone)
    const sources = new Set((c.req.query("sources") ?? "").split(","));
    const foreign = RADAR_FOREIGN_SOURCES.every((s) => sources.has(s));
    const result = await deps.radar
      .image(c.req.param("frame"), true, foreign, sources.has(RADAR_OPERA_SOURCE))
      .catch((err: unknown) => logUpstream("radar image", err));
    if (result?.status === "unknown-frame") return c.text("no such frame", 404);
    if (result?.status !== "ok") return c.text("radar unavailable", 503);
    return c.body(new Uint8Array(result.body), 200, {
      "content-type": "image/png",
      // a forecast frame is recomputed every few minutes; one the other products aren't
      // in yet (late, or a source down) is asked again soon
      "cache-control": `public, max-age=${result.partial ? 15 : 300}`,
    });
  });

  /**
   * Europe's rain around a frame's image (`around` in the frame list). `forecast` instead of an
   * id: the image around every forecast frame, grey, as nobody forecasts there.
   */
  app.get("/v1/radar/:frame{[0-9]{12}|forecast}/around", async (c) => {
    if (!deps.radar) return c.text("radar disabled", 503);
    const id = c.req.param("frame");
    const sources = new Set((c.req.query("sources") ?? "").split(","));
    const result = await deps.radar
      .around(id, true, sources.has(RADAR_OPERA_SOURCE) && sources.has("dpc"))
      .catch((err: unknown) => logUpstream("radar image", err));
    if (result?.status === "unknown-frame") return c.text("no such frame", 404);
    if (result?.status !== "ok") return c.text("radar unavailable", 503);
    return c.body(new Uint8Array(result.body), 200, {
      "content-type": "image/png",
      // (the forecast's too: its area changes with the region)
      "cache-control": `public, max-age=${result.partial ? 15 : 300}`,
    });
  });

  /** Wind and temperature for the next days (DWD's model ICON-EU): the hours there are. */
  app.get("/v1/weather-map", async (c) => {
    if (!deps.weatherMap) return c.json({ error: "weather map disabled" }, 503);
    try {
      const hours = await deps.weatherMap.hours();
      return c.json(hours, 200, { "cache-control": "public, max-age=300" });
    } catch (err) {
      logUpstream("weather map", err);
      return c.json({ error: "weather map unavailable" }, 502);
    }
  });

  app.get("/v1/weather-map/:id{[0-9]{10}-[0-9]{3}}/:field", async (c) => {
    if (!deps.weatherMap) return c.text("weather map disabled", 503);
    const field = c.req.param("field");
    if (!isWeatherMapField(field)) return c.text("no such field", 404);
    try {
      const png = await deps.weatherMap.picture(c.req.param("id"), field);
      if (!png) return c.text("no such hour", 404);
      // (its id names the run: it never changes)
      return c.body(new Uint8Array(png), 200, {
        "content-type": "image/png",
        "cache-control": "public, max-age=86400, immutable",
      });
    } catch (err) {
      logUpstream("weather map", err);
      return c.text("weather map unavailable", 503);
    }
  });

  /** Where street-level pictures exist (Panoramax vector tiles), for the map layer. */
  app.get("/v1/street/tiles/:z{[0-9]+}/:x{[0-9]+}/:y{[0-9]+}", async (c) => {
    const [z, x, y] = [c.req.param("z"), c.req.param("x"), c.req.param("y")].map(Number) as [
      number,
      number,
      number,
    ];
    const tile = await streetTiles.get(z, x, y);
    if (tile.status === "none")
      return c.body(null, 204, { "cache-control": "public, max-age=86400" });
    if (tile.status !== "ok") return c.text("street photos unavailable", 503);
    return c.body(tile.body as Uint8Array<ArrayBuffer>, 200, {
      "content-type": "application/vnd.mapbox-vector-tile",
      "cache-control": "public, max-age=21600",
    });
  });

  /** Individual photos near the centre of the street layer, including isolated panoramas. */
  app.get("/v1/street/viewpoints", async (c) => {
    const lat = num(c.req.query("lat"));
    const lon = num(c.req.query("lon"));
    if (lat === undefined || lon === undefined || !inRegion(lat, lon))
      return c.json({ error: "map centre outside the region" }, 400);
    try {
      const pictures = await street.viewpoints(lon, lat, c.req.query("close") === "1");
      c.header("cache-control", "public, max-age=60");
      return c.json({ pictures } satisfies StreetViewpointsResponse);
    } catch (err) {
      logUpstream("street viewpoints", err);
      return c.json({ error: "street pictures unavailable" }, 502);
    }
  });

  /** Best street-level picture within 150 m of a point. */
  app.get("/v1/street", async (c) => {
    const lat = num(c.req.query("lat"));
    const lon = num(c.req.query("lon"));
    if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180)
      return c.json({ error: "lat and lon required" }, 400);
    try {
      const picture = await street.near(lon, lat);
      c.header("cache-control", "public, max-age=3600");
      return c.json({ picture } satisfies StreetPictureResponse);
    } catch (err) {
      logUpstream("street", err);
      return c.json({ error: "street pictures unavailable" }, 502);
    }
  });

  /** One picture by id: the neighbours in its sequence. */
  app.get("/v1/street/:collection/:id", async (c) => {
    const { collection, id } = c.req.param();
    if (!validRef(collection, id)) return c.json({ error: "bad id" }, 400);
    try {
      const picture = await street.byId({ collection, id });
      c.header("cache-control", "public, max-age=3600");
      return c.json({ picture } satisfies StreetPictureResponse);
    } catch (err) {
      logUpstream("street", err);
      return c.json({ error: "street pictures unavailable" }, 502);
    }
  });

  /** An image through the cache: 404 if there is none, 503 if its server is too busy for us. */
  const sendImage = async (c: Context, src: string, kind?: "tile" | "ahead") => {
    const { signal } = c.req.raw;
    const image = await deps.images.get(src, signal, kind).catch((err: unknown) => {
      if (err instanceof UpstreamBusy) return err;
      return signal.aborted ? undefined : logUpstream("image", err);
    });
    if (image instanceof UpstreamBusy)
      return c.text("busy", 503, {
        "retry-after": String(image.retryAfterS),
        "cache-control": "no-store",
      });
    if (!image) return c.text("not found", 404);
    return c.body(new Uint8Array(image.body), 200, {
      "content-type": image.contentType,
      "cache-control": "public, max-age=604800, immutable",
    });
  };

  /** One full-resolution tile of a 360° picture (the viewer loads the ones in view). */
  app.get("/v1/street/:collection/:id/tiles/:col{[0-9]{1,2}}/:row{[0-9]{1,2}}", async (c) => {
    const { collection, id } = c.req.param();
    if (!validRef(collection, id)) return c.text("bad id", 400);
    const src = await street
      .tile({ collection, id }, Number(c.req.param("col")), Number(c.req.param("row")))
      .catch((err: unknown) => logUpstream("street", err));
    if (!src) return c.text("not found", 404);
    return sendImage(c, src, "tile");
  });

  app.get("/v1/image/:sig", async (c) => {
    const src = c.req.query("src") ?? "";
    if (!verify(deps.secret, src, c.req.param("sig")) || !allowedSource(src)) {
      return c.text("forbidden", 403);
    }
    // the web app's next street photo, before anyone steps there (apps/web/src/street/ahead.ts)
    return sendImage(c, src, c.req.header("x-ahead") ? "ahead" : undefined);
  });

  const imagery = deps.imagery;
  if (imagery) {
    /**
     * Imagery publishers + attribution. With `bbox=w,s,e,n&zoom=z` only those in that view
     * (the web app shows their attribution while the satellite layer is on); `tilted=1` for a
     * pitched view or the globe, which mix tile zooms.
     */
    app.get("/v1/imagery/sources", (c) => {
      const year = new Date().getFullYear();
      const bbox = (c.req.query("bbox") ?? "").split(",").map(Number);
      const zoom = num(c.req.query("zoom"));
      const inView =
        bbox.length === 4 && bbox.every(Number.isFinite) && zoom !== undefined
          ? sourcesInView(
              imagery.sources,
              bbox as [number, number, number, number],
              zoom,
              c.req.query("tilted") === "1",
              c.req.query("ground") === "1",
            )
          : [OVERVIEW_SOURCE, WORLDCOVER, ...imagery.sources.map((s) => s.source)];
      const body: ImagerySourcesResponse = {
        sources: inView.map((s) => publicInfo(s, year)),
        // the map's zoom, where the web app's layer begins (tiles are one zoom further in)
        minZoom: IMAGERY_MIN_ZOOM - 1,
        maxZoom: IMAGERY_MAX_ZOOM,
      };
      c.header("cache-control", "public, max-age=3600");
      return c.json(body);
    });

    // Current and historical views share the same overview, including where two mosaics
    // meet. Further in, a past year shows only that year's Dutch photos.
    const serveTile = async (c: Context) => {
      const z = Number(c.req.param("z"));
      const x = Number(c.req.param("x"));
      const y = Number(c.req.param("y"));
      const year = c.req.param("year");
      const history = year !== undefined && z >= ORTHO_MIN_ZOOM;
      const entry = history ? imagery.history?.get(Number(year)) : undefined;
      const ground = !history && z >= 15 && z <= 17 && c.req.query("ground") === "1";
      const layers = tileLayers(
        history ? (entry ? [entry] : []) : imagery.sources,
        z,
        x,
        y,
        ground,
      );
      const [first] = layers;
      if (!first) {
        // No open imagery here (or zoomed out): an empty tile, and the map shows what's below.
        // Not a 404: MapLibre logs every failed tile as an error.
        return c.body(EMPTY_PNG, 200, {
          "content-type": "image/png",
          "cache-control": "public, max-age=86400",
          "x-imagery-source": "none",
        });
      }
      if (layers.length === 1 && !ground) {
        const result = await imagery.tiles.get(
          first.source,
          z,
          x,
          y,
          first.transparent,
          c.req.raw.signal,
        );
        if (result.status !== "ok") {
          c.header("retry-after", "5");
          return c.text(result.status === "busy" ? "busy" : "upstream error", 503);
        }
        const remaining =
          result.expiresAt === undefined
            ? undefined
            : Math.floor((result.expiresAt - Date.now()) / 1000);
        return c.body(new Uint8Array(result.tile.body), 200, {
          "content-type": result.tile.contentType,
          "cache-control":
            remaining !== undefined
              ? remaining > 0
                ? `public, max-age=${remaining}`
                : "no-store"
              : history
                ? "public, max-age=2592000"
                : "public, max-age=604800",
          "x-imagery-source": first.source.id,
        });
      }
      const stacked = await imagery.tiles.getStacked(layers, z, x, y, c.req.raw.signal, ground);
      if (stacked.status !== "ok") {
        c.header("retry-after", "5");
        return c.text(stacked.status === "busy" ? "busy" : "upstream error", 503);
      }
      return c.body(new Uint8Array(stacked.tile.body), 200, {
        "content-type": stacked.tile.contentType,
        // a publisher's photos are missing: the whole tile again soon
        "cache-control": layers.some(
          ({ source }) => source.upstream.kind === "wmts" && source.upstream.maxAgeS !== undefined,
        )
          ? "no-store"
          : `public, max-age=${stacked.complete ? 604800 : 300}`,
        "x-imagery-source": stacked.drawn.join(","),
      });
    };
    app.get("/v1/imagery/history/:year{[0-9]{4}}/:z{[0-9]+}/:x{[0-9]+}/:y{[0-9]+}", serveTile);
    app.get("/v1/imagery/:z{[0-9]+}/:x{[0-9]+}/:y{[0-9]+}", serveTile);
  }

  return app;
}

/** A place to look up reviews for, from query parameters or JSON; undefined when unusable. */
function reviewQuery(p: Record<string, unknown>): ReviewQuery | undefined {
  const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 120) : "");
  const name = text(p.name);
  const lat = num(p.lat === undefined ? undefined : String(p.lat));
  const lon = num(p.lon === undefined ? undefined : String(p.lon));
  if (!name || lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return undefined;
  const osm = /^(node|way|relation)\/\d+$/.exec(text(p.osm))?.[0];
  const title =
    osm && typeof p.wikipedia === "string" && p.wikipedia.length <= 200
      ? parseWikipediaTag(p.wikipedia)?.title
      : undefined;
  const alt = text(p.alt);
  const city = text(p.city);
  return {
    name,
    lat,
    lon,
    ...(alt && alt !== name ? { altName: alt } : {}),
    ...(osm ? { osm } : {}),
    ...(title && !title.includes("#") ? { articleTitle: title } : {}),
    ...(city ? { city } : {}),
  };
}
