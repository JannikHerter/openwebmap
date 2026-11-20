import { Hono } from "hono";
import { compress } from "hono/compress";
import { getMedia, type MediaDeps } from "./media.ts";
import { allowedSource, type ImageCache, verify } from "./proxy.ts";

const num = (v: string | undefined) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : undefined;
};

export function createApp(deps: MediaDeps & { images: ImageCache }): Hono {
  const app = new Hono();
  app.use("/v1/media", compress());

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
