import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getMedia } from "../src/media.ts";
import { allowedSource, proxyUrl, sign, verify } from "../src/proxy.ts";
import {
  commonsTitlesFromTags,
  formatLicense,
  parseCommonsCategory,
  parseCommonsImageInfo,
  parseWikidata,
  parseWikipediaSummary,
  parseWikipediaTag,
  selectPanoramax,
} from "../src/sources.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as never;

// Brauhaus Früh am Dom, Am Hof 12, Köln (OSM way 142820042)
const FRUEH: [number, number] = [6.95665, 50.94055];

describe("source parsers (real API responses)", () => {
  it("reads Commons titles from OSM image / wikimedia_commons tags", () => {
    expect(
      commonsTitlesFromTags({
        image:
          "https://commons.wikimedia.org/wiki/File:Fr%C3%BCh_Brauhaus_K%C3%B6ln_-_Am_Hof_12_%284608-10%29.jpg",
        commons: "Category:Früh (brewery)",
      }),
    ).toEqual({
      files: ["File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg"],
      category: "Category:Früh (brewery)",
    });
    // arbitrary web images are ignored (unknown licence)
    expect(commonsTitlesFromTags({ image: "https://example.com/a.jpg" }).files).toEqual([]);
  });

  it("parses Commons imageinfo with author and licence", () => {
    const photos = parseCommonsImageInfo(fixture("commons-imageinfo.json"));
    expect(photos.length).toBeGreaterThan(0);
    const p = photos[0];
    expect(p?.src).toMatch(/^https:\/\/(upload|thumb)\.wikimedia\.org\//);
    expect(p?.license).toBe("CC BY-SA 4.0");
    expect(p?.author).toBeTruthy();
    expect(p?.author).not.toMatch(/</); // HTML stripped
  });

  it("keeps the asked-for order and drops logos and banners", () => {
    const page = (title: string, w = 960, h = 640) => ({
      title,
      imageinfo: [
        { thumburl: `https://upload.wikimedia.org/${title}`, thumbwidth: w, thumbheight: h },
      ],
    });
    const photos = parseCommonsImageInfo(
      {
        query: {
          pages: [
            page("File:A building.jpg"),
            page("File:Rijksmuseum logo.svg", 960, 113),
            page("File:Rijksmuseum Amsterdam.jpg"),
            page("File:Wappen Köln.png", 600, 700),
          ],
        },
      },
      ["File:Rijksmuseum_Amsterdam.jpg", "File:Rijksmuseum logo.svg", "File:A building.jpg"],
    );
    expect(photos.map((p) => p.src.split("/").pop())).toEqual([
      "File:Rijksmuseum Amsterdam.jpg",
      "File:A building.jpg",
    ]);
  });

  it("parses category members, Wikidata and Wikipedia", () => {
    expect(
      parseCommonsCategory(fixture("commons-category.json")).every((t) => t.startsWith("File:")),
    ).toBe(true);
    const wd = parseWikidata(fixture("wikidata-entity.json"), "de");
    expect(wd.images[0]).toMatch(/^File:Früh Brauhaus/);
    expect(wd.description).toBe("deutsche Bierbrauerei");
    expect(wd.wikipedia?.lang).toBe("de");
    const summary = parseWikipediaSummary(fixture("wikipedia-summary.json"));
    expect(summary?.text).toMatch(/Kölner Bierbrauerei/);
    expect(summary?.text.length).toBeLessThanOrEqual(330);
    expect(parseWikipediaTag("de:Cölner Hofbräu Früh")).toEqual({
      lang: "de",
      title: "Cölner Hofbräu Früh",
    });
  });

  it("picks street-level photos that look at the place", () => {
    const photos = selectPanoramax(fixture("panoramax-search.json"), FRUEH, 60, 3);
    expect(photos.length).toBeGreaterThan(0);
    expect(photos[0]?.license).toBe("CC BY-SA 4.0");
    expect(photos[0]?.kind).toBe("street");
    // the card loads the 500 px thumbnail, not the 2048 px picture
    expect(photos[0]?.smallSrc).toMatch(/\/thumb\.jpg$/);
    // far away target: nothing
    expect(selectPanoramax(fixture("panoramax-search.json"), [7.5, 51.5])).toEqual([]);
    expect(formatLicense("CC-BY-4.0")).toBe("CC BY 4.0");
  });
});

describe("image proxy", () => {
  it("only accepts its own signatures and allowed hosts", () => {
    const src = "https://upload.wikimedia.org/x.jpg";
    const sig = sign("secret", src);
    expect(verify("secret", src, sig)).toBe(true);
    expect(verify("secret", "https://upload.wikimedia.org/other.jpg", sig)).toBe(false);
    expect(verify("other-secret", src, sig)).toBe(false);
    expect(allowedSource(src)).toBe(true);
    expect(allowedSource("https://panoramax.openstreetmap.fr/derivates/x/thumb")).toBe(true);
    expect(allowedSource("https://evil.example.com/x.jpg")).toBe(false);
    expect(allowedSource("https://panoramax.evil.com/x.jpg")).toBe(false);
    expect(allowedSource("https://api.panoramax.xyz/api/pictures/1/hd.jpg")).toBe(true);
    expect(allowedSource("http://upload.wikimedia.org/x.jpg")).toBe(false);
    expect(proxyUrl("/api/places", "secret", src)).toMatch(
      /^\/api\/places\/v1\/image\/[\w-]{22}\?src=/,
    );
  });
});

describe("getMedia", () => {
  it("combines Commons, Wikipedia and Panoramax into proxied photos + description", async () => {
    const responses: Record<string, string> = {
      "wikidata.org": "wikidata-entity.json",
      "panoramax.xyz": "panoramax-search.json",
      "prop=imageinfo": "commons-imageinfo.json",
      "wikipedia.org": "wikipedia-summary.json",
      categorymembers: "commons-category.json",
    };
    const fetched: string[] = [];
    const media = await getMedia(
      {
        lat: FRUEH[1],
        lon: FRUEH[0],
        wikidata: "Q153852",
        wikipedia: "de:Cölner Hofbräu Früh",
        image: "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
        lang: "de",
      },
      {
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        fetchJson: async (url) => {
          fetched.push(url);
          const name = Object.entries(responses).find(([k]) => url.includes(k))?.[1];
          if (!name) throw new Error(`unexpected ${url}`);
          return fixture(name);
        },
      },
    );
    expect(media.photos.length).toBeGreaterThan(1);
    expect(media.photos.every((p) => p.url.startsWith("/api/places/v1/image/"))).toBe(true);
    expect(media.photos.some((p) => p.source === "Panoramax")).toBe(true);
    expect(media.description?.source).toBe("Wikipedia");
    // a phone-sized Commons thumbnail at one of Wikimedia's standard widths (480 px is not)
    const commons = media.photos.find((p) => p.source === "Wikimedia Commons" && p.smallUrl);
    const src = new URL(commons?.smallUrl ?? "", "http://x").searchParams.get("src") ?? "";
    expect(src).toMatch(/\/500px-/);
    // nothing goes to a host we don't know
    expect(fetched.every((u) => /wikidata|wikimedia|wikipedia|panoramax/.test(u))).toBe(true);
  });

  it("survives failing sources", async () => {
    const media = await getMedia(
      { lat: 1, lon: 1, wikidata: "Q1", lang: "en" },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: async () => {
          throw new Error("down");
        },
      },
    );
    expect(media).toEqual({ photos: [] });
  });
});

describe("image cache downloads", () => {
  const png = (bytes: number, headers: Record<string, string> = {}) =>
    new Response(new Uint8Array(bytes), { headers: { "content-type": "image/png", ...headers } });

  it("follows a redirect only to an allowed host, and stops at 8 MB", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ImageCache } = await import("../src/proxy.ts");
    const dir = mkdtempSync(join(tmpdir(), "owm-img-"));
    const real = globalThis.fetch;
    const answers = new Map<string, () => Response>([
      ["https://upload.wikimedia.org/a.png", () => png(10)],
      [
        "https://upload.wikimedia.org/moved.png",
        () => new Response(null, { status: 302, headers: { location: "https://evil.example/x" } }),
      ],
      [
        "https://upload.wikimedia.org/hop.png",
        () => new Response(null, { status: 301, headers: { location: "/a.png" } }),
      ],
      ["https://upload.wikimedia.org/huge.png", () => png(9 * 1024 * 1024)],
    ]);
    globalThis.fetch = (async (url: string) =>
      answers.get(String(url))?.() ?? new Response(null, { status: 404 })) as typeof fetch;
    try {
      const cache = new ImageCache(dir, 1e9, "test");
      expect((await cache.get("https://upload.wikimedia.org/a.png"))?.body.length).toBe(10);
      expect(await cache.get("https://upload.wikimedia.org/moved.png")).toBeUndefined();
      expect((await cache.get("https://upload.wikimedia.org/hop.png"))?.body.length).toBe(10);
      expect(await cache.get("https://upload.wikimedia.org/huge.png")).toBeUndefined();
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
