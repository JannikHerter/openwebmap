import { Hono } from "hono";
import { compress } from "hono/compress";
import type { ChargingStore } from "./charging/store.ts";
import { getMedia, type MediaDeps } from "./media.ts";
import { allowedSource, type ImageCache, verify } from "./proxy.ts";

const num = (v: string | undefined) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : undefined;
};

export function createApp(
  deps: MediaDeps & { images: ImageCache; charging?: ChargingStore },
): Hono {
  const app = new Hono();
  app.use("/v1/media", compress());
  app.use("/v1/charging", compress());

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
