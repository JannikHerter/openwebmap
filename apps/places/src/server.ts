import { Hono } from "hono";
import { compress } from "hono/compress";
import type { ChargingStore } from "./charging/store.ts";
import { getMedia, type MediaDeps } from "./media.ts";
import { createOsmNote, type NoteLimiter, validateNote } from "./notes.ts";
import { allowedSource, type ImageCache, verify } from "./proxy.ts";
import type { WarningStore } from "./weather/dwd.ts";

const num = (v: string | undefined) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : undefined;
};

export function createApp(
  deps: MediaDeps & {
    images: ImageCache;
    charging?: ChargingStore;
    warnings?: WarningStore;
    notes?: { limiter: NoteLimiter; osmApi: string; fetch?: typeof fetch };
  },
): Hono {
  const app = new Hono();
  app.use("/v1/media", compress());
  app.use("/v1/charging", compress());
  app.use("/v1/warnings", compress());

  app.get("/health", (c) => c.json({ ok: true }));

  /** Photos + description for a place. Inputs are the place's OSM tags and position. */
  app.get("/v1/media", async (c) => {
    const q = c.req.query();
    const lat = num(q.lat);
    const lon = num(q.lon);
    const media = await getMedia(
      {
        ...(lat !== undefined ? { lat } : {}),
        ...(lon !== undefined ? { lon } : {}),
        ...(q.wikidata ? { wikidata: q.wikidata } : {}),
        ...(q.wikipedia ? { wikipedia: q.wikipedia } : {}),
        ...(q.image ? { image: q.image } : {}),
        ...(q.commons ? { commons: q.commons } : {}),
        lang: /^[a-z]{2}$/.test(q.lang ?? "") ? (q.lang as string) : "en",
      },
      deps,
    );
    c.header("cache-control", "public, max-age=3600");
    return c.json(media);
  });

  /**
   * Live EV charging availability (NL: NDW DOT-NL, LU: Chargy) in a bbox
   * `?bbox=w,s,e,n` — at most 0.25 square degrees (a city), so it's no bulk download.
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
    return c.json(deps.charging.inBbox(W, S, E, N));
  });

  /**
   * Official weather warnings (DE: DWD) at points: `?points=lon,lat;lon,lat…` (≤ 200 points,
   * e.g. a place or samples along a route).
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
    if (!deps.warnings) return c.json({ warnings: [] });
    c.header("cache-control", "public, max-age=120");
    return c.json(deps.warnings.at(points));
  });

  /** "Report a problem": creates an anonymous OSM note (ADR 0006). */
  app.post("/v1/notes", async (c) => {
    if (!deps.notes) return c.json({ error: "notes disabled" }, 503);
    const input = validateNote(await c.req.json().catch(() => undefined));
    if (typeof input === "string") return c.json({ error: input }, 400);
    // behind the gateway: the client is the first X-Forwarded-For entry
    const ip = (c.req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || "unknown";
    if (!deps.notes.limiter.take(ip)) return c.json({ error: "too many notes, try later" }, 429);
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
  app.get("/v1/image/:sig", async (c) => {
    const src = c.req.query("src") ?? "";
    if (!verify(deps.secret, src, c.req.param("sig")) || !allowedSource(src)) {
      return c.text("forbidden", 403);
    }
    const image = await deps.images.get(src).catch(() => undefined);
    if (!image) return c.text("not found", 404);
    return c.body(new Uint8Array(image.body), 200, {
      "content-type": image.contentType,
      "cache-control": "public, max-age=604800, immutable",
    });
  });

  return app;
}
