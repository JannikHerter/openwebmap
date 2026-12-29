import type { StreetPicture } from "@openwebmap/shared";
import { describe, expect, it, vi } from "vitest";
import { allowedSource, allowFederatedHosts } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";
import {
  bboxAround,
  instanceHosts,
  nearestPicture,
  type PanoramaxItem,
  parseStreetItem,
  StreetPictures,
  tileSource,
} from "../src/street.ts";
import { commonsSearchUrl, parseCommonsPanorama } from "../src/street-commons.ts";

const ID = "e14083d7-8149-49d9-858c-285b5514ace1";
const COLLECTION = "1cfc5bf7-f500-4b6b-8e33-ef41c71485c0";
const PREV = "2e2c2776-90ea-4bf1-ab13-c3204b6a28e7";
const NEXT = "72204998-d19e-4e89-97bd-367d64454cde";
const RELATED = "02378aa0-fd58-4389-a439-fcb55c4f792d";
const OTHER = "c4faae73-3394-4ea2-a671-234a97ea2bc5";

const item: PanoramaxItem = {
  id: ID,
  collection: COLLECTION,
  geometry: { coordinates: [6.95721, 50.94192] },
  properties: {
    datetime: "2025-01-08T13:12:38+00:00",
    license: "CC-BY-SA-4.0",
    "view:azimuth": 192,
    "pers:interior_orientation": { field_of_view: 360 },
  },
  assets: { sd: { href: "https://nl.panoramax.xyz/derivates/18/4f/sd.jpg" } },
  providers: [{ name: "Panoramax Test-NL" }, { name: "City of Amsterdam" }],
  links: [
    { rel: "prev", id: PREV, geometry: { coordinates: [6.9572, 50.94188] } },
    { rel: "next", id: NEXT, geometry: { coordinates: [6.95722, 50.94196] } },
    { rel: "collection" },
    {
      rel: "related",
      id: RELATED,
      href: `/api/collections/${OTHER}/items/${RELATED}`,
      datetime: "2024-06-03T07:15:12Z",
      geometry: { coordinates: [6.95731, 50.94191] },
    },
  ],
};

const proxied = (src: string) => `/proxy?src=${encodeURIComponent(src)}`;

describe("parseStreetItem", () => {
  it("maps a Panoramax item, with the image behind our proxy", () => {
    const p = parseStreetItem(item, proxied);
    expect(p).toMatchObject({
      id: ID,
      collection: COLLECTION,
      panorama: true,
      azimuth: 192,
      license: "CC BY-SA 4.0",
      author: "Panoramax Test-NL / City of Amsterdam",
      prev: { collection: COLLECTION, id: PREV, lngLat: [6.9572, 50.94188] },
      next: { collection: COLLECTION, id: NEXT, lngLat: [6.95722, 50.94196] },
      related: [
        {
          collection: OTHER,
          id: RELATED,
          lngLat: [6.95731, 50.94191],
          takenAt: "2024-06-03T07:15:12Z",
        },
      ],
    });
    expect(p?.url.startsWith("/proxy?src=")).toBe(true);
  });

  it("rejects images from hosts the proxy doesn't allow", () => {
    const evil = { ...item, assets: { sd: { href: "https://evil.example/x.jpg" } } };
    expect(parseStreetItem(evil, proxied)).toBeUndefined();
  });

  it("drops pictures under a non-commercial or no-derivatives licence", () => {
    for (const license of ["CC-BY-NC-SA-4.0", "CC-BY-ND-4.0"]) {
      const p = { ...item, properties: { ...item.properties, license } };
      expect(parseStreetItem(p, proxied)).toBeUndefined();
    }
    const etalab = { ...item, properties: { ...item.properties, license: "etalab-2.0" } };
    expect(parseStreetItem(etalab, proxied)).toBeDefined();
  });

  it("offers the full-resolution tiles of a 360° picture", () => {
    const tiled: PanoramaxItem = {
      ...item,
      properties: {
        ...item.properties,
        "tiles:tile_matrix_sets": {
          geovisio: { tileMatrix: [{ matrixWidth: 8, matrixHeight: 4 }] },
        },
      } as PanoramaxItem["properties"],
      asset_templates: {
        tiles: { href: "https://nl.panoramax.xyz/derivates/18/4f/tiles/{TileCol}_{TileRow}.jpg" },
      },
    };
    expect(parseStreetItem(tiled, proxied)?.tiles).toEqual({ cols: 8, rows: 4 });
    expect(tileSource(tiled, 7, 3)).toBe("https://nl.panoramax.xyz/derivates/18/4f/tiles/7_3.jpg");
    expect(tileSource(tiled, 8, 0)).toBeUndefined();
    expect(parseStreetItem(item, proxied)?.tiles).toBeUndefined();
  });

  it("loads the sign and panel at full resolution on IGN's direct storage URLs", () => {
    const root =
      "https://panoramax-storage-public-fast.s3.gra.perf.cloud.ovh.net/derivates/e1/40/83/d7/8149-49d9-858c-285b5514ace1";
    const ign = {
      ...item,
      properties: {
        ...item.properties,
        license: "etalab-2.0",
        "tiles:tile_matrix_sets": {
          geovisio: { tileMatrix: [{ matrixWidth: 16, matrixHeight: 8 }] },
        },
      },
      assets: { sd: { href: `${root}/sd.jpg` } },
      asset_templates: { tiles: { href: `${root}/tiles/{TileCol}_{TileRow}.jpg` } },
    };
    expect(parseStreetItem(ign, proxied)).toMatchObject({
      url: proxied(ign.assets.sd.href),
      tiles: { cols: 16, rows: 8 },
      license: "etalab-2.0",
    });
    expect(tileSource(ign, 15, 7)).toBe(`${root}/tiles/15_7.jpg`);
    expect(allowedSource(`${root}/hd.jpg`)).toBe(false);
    expect(allowedSource(ign.assets.sd.href.replace("/derivates/", "/main-pictures/"))).toBe(false);
  });

  it("ignores malformed neighbour ids", () => {
    const p = parseStreetItem({ ...item, links: [{ rel: "next", id: "../../admin" }] }, proxied);
    expect(p?.next).toBeUndefined();
  });
});

describe("Panoramax federation", () => {
  it("allows the open instances' hosts and their subdomains, on the standard port", () => {
    const hosts = instanceHosts({
      instances: [
        { url: "https://panoramax.osm.be", configuration: { license: { id: "CC-BY-SA-4.0" } } },
        {
          url: "https://panoramax.foxel.org",
          configuration: { license: { id: "CC-BY-NC-SA-4.0" } },
        },
        { url: "http://insecure.example.org" },
        { url: "https://192.168.1.10" },
        { url: "not a url" },
      ],
    });
    expect(hosts).toEqual(["panoramax.osm.be"]);
    expect(allowedSource("https://images.panoramax.osm.be/x.jpg")).toBe(false);
    allowFederatedHosts(hosts);
    expect(allowedSource("https://images.panoramax.osm.be/x.jpg")).toBe(true);
    expect(allowedSource("https://images.panoramax.osm.be:8443/x.jpg")).toBe(false);
    expect(allowedSource("https://panoramax.osm.be.evil.example/x.jpg")).toBe(false);
    expect(allowedSource("https://panoramax.foxel.org/x.jpg")).toBe(false);
    allowFederatedHosts([]);
  });
});

describe("nearestPicture", () => {
  const now = Date.parse("2026-11-21T00:00:00Z");
  const at = (lon: number, takenAt: string, extra: Partial<StreetPicture> = {}) =>
    ({ lngLat: [lon, 50.94], takenAt, url: "/x", panorama: false, ...extra }) as StreetPicture;

  it("prefers a recent picture when the distance is similar", () => {
    const old = at(6.9581, "2012-01-01T00:00:00Z");
    const recent = at(6.9583, "2026-01-01T00:00:00Z");
    expect(nearestPicture([old, recent], [6.958, 50.94], now)).toBe(recent);
  });

  it("ignores pictures beyond the search radius", () => {
    expect(nearestPicture([at(6.97, "2026-01-01T00:00:00Z")], [6.958, 50.94], now)).toBeUndefined();
  });

  it("prefers a 360° picture to a MapComplete close-up at the same distance", () => {
    const closeUp = at(6.9581, "2026-01-01T00:00:00Z", {
      url: `/img?src=${encodeURIComponent("https://panoramax.mapcomplete.org/derivates/x.jpg")}`,
    });
    const pano = at(6.9583, "2025-01-01T00:00:00Z", { panorama: true });
    expect(nearestPicture([closeUp, pano], [6.958, 50.94], now)).toBe(pano);
  });

  it("boxes the search around the point", () => {
    const [w, s, e, n] = bboxAround(13.39, 52.516, 150).split(",").map(Number) as [
      number,
      number,
      number,
      number,
    ];
    expect(n - s).toBeCloseTo(300 / 111_320, 5);
    expect(e - w).toBeGreaterThan(n - s);
  });
});

describe("GET /v1/street", () => {
  const urls: string[] = [];
  const warmed: string[] = [];
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: { warm: (src: string) => warmed.push(src) } as never,
    fetchJson: async (url) => {
      urls.push(url);
      if (url.includes("/search?")) return { features: [item] };
      return item;
    },
  });

  it("returns the nearest picture with a signed image url", async () => {
    const res = await app.request("/v1/street?lat=50.9419&lon=6.9572");
    expect(res.status).toBe(200);
    // any picture in a box, not only those looking at the point (place_position)
    expect(urls.some((u) => u.includes("/search?bbox="))).toBe(true);
    expect(urls.some((u) => u.includes("place_position"))).toBe(false);
    const body = (await res.json()) as { picture: StreetPicture };
    expect(body.picture.id).toBe(ID);
    expect(body.picture.url).toMatch(/^\/api\/places\/v1\/image\/[\w-]+\?src=/);
    // its file is on the way before the browser asks for it
    expect(warmed).toEqual(["https://nl.panoramax.xyz/derivates/18/4f/sd.jpg"]);
  });

  it("loads a neighbour by id", async () => {
    const before = warmed.length;
    const res = await app.request(`/v1/street/${COLLECTION}/${ID}`);
    expect(res.status).toBe(200);
    expect(urls.some((u) => u.endsWith(`/collections/${COLLECTION}/items/${ID}`))).toBe(true);
    // maybe only looked up ahead: no file is fetched for it
    expect(warmed).toHaveLength(before);
  });

  it("rejects bad input without calling upstream", async () => {
    const before = urls.length;
    expect((await app.request("/v1/street?lat=999&lon=6")).status).toBe(400);
    expect((await app.request(`/v1/street/${COLLECTION}/not-a-uuid`)).status).toBe(400);
    expect(urls.length).toBe(before);
  });
});

/** A Commons search answer, trimmed from a real one at Gendarmenmarkt (Berlin). */
const commonsPage = (pageid: number, lat: number, lon: number, extra: object = {}) => ({
  pageid,
  title: `File:Mapillary (eserte) 2022-05-12 ${pageid}.jpg`,
  imageinfo: [
    {
      width: 5760,
      height: 2880,
      mime: "image/jpeg",
      url: `https://upload.wikimedia.org/wikipedia/commons/0/00/${pageid}.jpg`,
      thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/0/00/${pageid}.jpg/3840px-${pageid}.jpg`,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:${pageid}.jpg`,
      extmetadata: {
        DateTimeOriginal: { value: "Taken on 12 May 2022, 15:51:35" },
        Credit: {
          value:
            "This file comes from <b>Mapillary</b>, a service for sharing geotagged photos. All photos are under a CC BY-SA 4.0 license meaning the individual photographer must be credited for each image.",
        },
        Artist: { value: 'eserte <span class="noprint"><a href="//commons"><img></a></span>' },
        LicenseShortName: { value: "CC BY-SA 4.0" },
      },
    },
  ],
  coordinates: [{ lat, lon, primary: true }],
  ...extra,
});

describe("GET /v1/street/viewpoints", () => {
  it("keeps isolated panoramas alongside flat photos and sequences, with their own credits and signed URLs", async () => {
    const urls: string[] = [];
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      fetchJson: async (url) => {
        urls.push(url);
        if (url.includes("commons.wikimedia.org"))
          return { query: { pages: [commonsPage(7, 50.9425, 6.957), commonsPage(8, 52, 13)] } };
        return {
          features: [
            item,
            { ...item, id: OTHER, links: [], geometry: { coordinates: [6.9574, 50.942] } },
            { ...item, id: NEXT, properties: { license: "etalab-2.0" } },
            { ...item, properties: { license: "CC-BY-NC-4.0" } },
            { ...item, properties: {} },
            { ...item, assets: { sd: { href: "https://example.org/a.jpg" } } },
            { ...item, assets: {} },
          ],
        };
      },
    });
    const path = "/v1/street/viewpoints";
    expect((await app.request(`${path}?lon=0&lat=0`)).status).toBe(400);
    const [res] = await Promise.all([
      app.request(`${path}?lon=6.9572&lat=50.9419`),
      app.request(`${path}?lon=6.9573&lat=50.942`),
    ]);
    expect(urls).toHaveLength(2);
    const { pictures } = (await res.json()) as { pictures: StreetPicture[] };
    expect(pictures.map((p) => p.id)).toEqual([ID, OTHER, NEXT, "7"]);
    expect(pictures[0]?.prev?.id).toBe(PREV);
    expect(pictures[1]?.prev).toBeUndefined();
    expect(pictures[2]?.panorama).toBe(false);
    expect(pictures[3]).toMatchObject({
      author: "eserte",
      source: "Wikimedia Commons",
      license: "CC BY-SA 4.0",
    });
    expect(pictures.every((p) => p.url.startsWith("/api/places/v1/image/"))).toBe(true);
  });

  it("still shows a Commons panorama when the federation is down", async () => {
    const street = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url) => {
        if (url.includes("panoramax")) throw new Error("down");
        return { query: { pages: [commonsPage(7, 50.942, 6.957), commonsPage(8, 50.943, 6.957)] } };
      },
    });
    expect((await street.viewpoints(6.957, 50.942, true)).map((p) => p.id)).toEqual(["7"]);
    // An empty area needs both sources to have answered.
    await expect(street.viewpoints(6.96, 50.94, true)).rejects.toThrow("unavailable");
  });
});

describe("Commons 360° pictures", () => {
  it("maps an equirectangular file, behind our proxy, without heading or neighbours", () => {
    const p = parseCommonsPanorama(commonsPage(203922931, 52.5139147, 13.3894981), proxied);
    expect(p).toEqual({
      collection: "commons",
      id: "203922931",
      lngLat: [13.3894981, 52.5139147],
      url: proxied(
        "https://upload.wikimedia.org/wikipedia/commons/thumb/0/00/203922931.jpg/3840px-203922931.jpg",
      ),
      panorama: true,
      source: "Wikimedia Commons",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:203922931.jpg",
      author: "eserte",
      license: "CC BY-SA 4.0",
      takenAt: "2022-05-12T00:00:00.000Z",
    });
  });

  it("drops files with unsupported licences or extra credit instructions before signing", () => {
    const page = commonsPage(3, 52.5, 13.4);
    const meta = page.imageinfo[0]?.extmetadata as Record<string, { value: string }>;
    const sign = vi.fn(proxied);
    meta.Permission = { value: "Link to my website" };
    expect(parseCommonsPanorama(page, sign)).toBeUndefined();
    delete meta.Permission;
    meta.LicenseShortName = { value: "GFDL" };
    expect(parseCommonsPanorama(page, sign)).toBeUndefined();
    expect(sign).not.toHaveBeenCalled();
  });

  it("skips partial panoramas and files without a position", () => {
    const wide = commonsPage(1, 52.5, 13.4);
    wide.imageinfo[0] = { ...wide.imageinfo[0], height: 1000 } as never;
    expect(parseCommonsPanorama(wide, proxied)).toBeUndefined();
    expect(parseCommonsPanorama(commonsPage(2, 52.5, 13.4, { coordinates: [] }), proxied)).toBe(
      undefined,
    );
  });

  it("searches {{Pano360}} files around the point", () => {
    const url = decodeURIComponent(commonsSearchUrl(13.3895, 52.5139, 30));
    expect(new URL(url).searchParams.get("iiextmetadatafilter")?.split("|")).toEqual(
      expect.arrayContaining([
        "Artist",
        "LicenseShortName",
        "Permission",
        "Attribution",
        "Credit",
        "DateTimeOriginal",
      ]),
    );
    expect(url).toContain("hastemplate:Pano360 nearcoord:30m,52.51390,13.38950");
  });
});

describe("near: Panoramax first, Commons where it has no 360° picture", () => {
  const flat: PanoramaxItem = {
    ...item,
    // 60 m north, not a panorama
    geometry: { coordinates: [6.9572, 50.9425] },
    properties: { ...item.properties, "pers:interior_orientation": { field_of_view: 70 } },
  };
  const street = (panoramax: PanoramaxItem[], commons: () => unknown) => {
    const urls: string[] = [];
    const pictures = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url) => {
        urls.push(url);
        if (url.startsWith("https://commons.wikimedia.org/")) return commons();
        if (url.includes("/search?")) return { features: panoramax };
        return panoramax.find((f) => url.endsWith(`/items/${f.id}`)) ?? null;
      },
    });
    return { pictures, urls };
  };
  const nearby = { query: { pages: [commonsPage(7, 50.94192, 6.95722)] } };

  it("keeps a Panoramax 360° picture without asking Commons", async () => {
    const { pictures, urls } = street([item], () => nearby);
    expect((await pictures.near(6.9572, 50.9419))?.source).toBe("Panoramax");
    expect(urls.some((u) => u.includes("commons"))).toBe(false);
  });

  it("doesn't ask Commons when a Panoramax 360° picture is within 150 m", async () => {
    // a flat one within 30 m, the 360° one 60 m away
    const close = {
      ...flat,
      id: OTHER,
      geometry: { coordinates: [6.9572, 50.9419] as [number, number] },
    };
    const far360 = { ...item, geometry: { coordinates: [6.9572, 50.9425] as [number, number] } };
    const urls: string[] = [];
    const pictures = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url) => {
        urls.push(url);
        if (url.includes("/search?"))
          return { features: url.includes("50.9416") ? [close] : [close, far360] };
        return null;
      },
    });
    await pictures.near(6.9572, 50.9419);
    expect(urls.filter((u) => u.includes("/search?"))).toHaveLength(2);
    expect(urls.some((u) => u.includes("commons"))).toBe(false);
  });

  it("asks Commons when the only Panoramax 360° picture is in the box's corner", async () => {
    // 120 m north and 120 m east: in the 150 m box, 170 m away
    const corner = { ...item, geometry: { coordinates: [6.9589, 50.943] as [number, number] } };
    const { pictures, urls } = street([corner], () => nearby);
    expect(await pictures.near(6.9572, 50.9419)).toMatchObject({ collection: "commons" });
    expect(urls.some((u) => u.includes("commons"))).toBe(true);
  });

  it("keeps the close picture when the wider search fails", async () => {
    const close = { ...flat, geometry: { coordinates: [6.9572, 50.9419] as [number, number] } };
    const urls: string[] = [];
    const pictures = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url) => {
        urls.push(url);
        if (url.startsWith("https://commons.wikimedia.org/")) return { query: { pages: [] } };
        if (!url.includes("/search?")) return close;
        if (urls.filter((u) => u.includes("/search?")).length > 1) throw new Error("timeout");
        return { features: [close] };
      },
    });
    expect((await pictures.near(6.9572, 50.9419))?.id).toBe(ID);
  });

  it("prefers a close Commons 360° picture to a flat one further away", async () => {
    const { pictures } = street([flat], () => nearby);
    expect(await pictures.near(6.9572, 50.9419)).toMatchObject({ collection: "commons", id: "7" });
  });

  it("keeps the flat picture when Commons fails", async () => {
    const { pictures } = street([flat], () => {
      throw new Error("down");
    });
    expect((await pictures.near(6.9572, 50.9419))?.source).toBe("Panoramax");
  });

  it("looks the flat picture up while Commons searches", async () => {
    let answerItem = (_: PanoramaxItem) => {};
    const item = new Promise<PanoramaxItem>((resolve) => {
      answerItem = resolve;
    });
    const warmed: string[] = [];
    const pictures = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      warm: (src) => warmed.push(src),
      fetchJson: async (url) => {
        if (url.includes("/search?")) return { features: [flat] };
        if (url.includes("/items/")) return item;
        // only once Commons is asked: one after the other, this would never end
        answerItem(flat);
        return { query: { pages: [] } };
      },
    });
    expect((await pictures.near(6.9572, 50.9419))?.next?.id).toBe(NEXT);
    // Commons might have had a better one: no file before that is known
    expect(warmed).toEqual([]);
  });
});

describe("byId", () => {
  it("asks Panoramax once for a picture wanted again meanwhile, and again after a failure", async () => {
    const answers: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = [];
    const pictures = new StreetPictures({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    });
    const ref = { collection: COLLECTION, id: ID };
    const failing = [pictures.byId(ref), pictures.byId(ref)];
    expect(answers).toHaveLength(1);
    answers[0]?.reject(new Error("down"));
    for (const p of failing) await expect(p).rejects.toThrow("down");
    const again = [pictures.byId(ref), pictures.byId(ref)];
    expect(answers).toHaveLength(2);
    answers[1]?.resolve(item);
    for (const p of again) expect((await p)?.id).toBe(ID);
    expect((await pictures.byId(ref))?.id).toBe(ID);
    expect(answers).toHaveLength(2);
  });
});
