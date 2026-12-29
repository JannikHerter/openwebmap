import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PlaceMediaResponse } from "@openwebmap/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiter } from "../src/limits.ts";
import {
  cachedSearch,
  clearSearchCache,
  commonsSearch,
  getMedia,
  withoutTagged,
} from "../src/media.ts";
import { allowedSource, proxyUrl, sign, verify } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";
import {
  commonsTitlesFromTags,
  formatLicense,
  nameCanMatch,
  panoramaxIdsFromTag,
  parseCommonsCategory,
  parseCommonsGeosearch,
  parseCommonsImageInfo,
  parseCommonsSearch,
  parsePanoramaxTagged,
  parseWikidata,
  parseWikidataContact,
  parseWikipediaSummary,
  parseWikipediaTag,
  selectPanoramax,
  textLanguages,
  titleNamesPlace,
  wikiLanguageTag,
  wikipediaSummaryImage,
  wikipediaSummaryItem,
} from "../src/sources.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as never;

// Brauhaus Früh am Dom, Am Hof 12, Köln (OSM way 142820042)
const FRUEH: [number, number] = [6.95665, 50.94055];

// each test asks Commons itself; a fake clock never outlives its test (also when it fails)
beforeEach(() => clearSearchCache());
afterEach(() => vi.restoreAllMocks());

describe("source parsers (real API responses)", () => {
  it("reads address, postcode and phone of a Wikidata item", () => {
    // the Rijksmuseum (Q190804): OSM's museum area has no addr:* (the geocoder answers the
    // nearest street, Paulus Potterstraat)
    expect(parseWikidataContact(fixture("wikidata-rijksmuseum.json"), "en")).toEqual({
      address: "Museumstraat 1",
      postcode: "1071XX",
      phone: "+31-20-674-7352",
    });
  });

  it("picks the address in the user's language, best rank first, as plain text", () => {
    const claim = (text: string, language: string, rank = "normal") => ({
      rank,
      mainsnak: { datavalue: { value: { text, language } } },
    });
    const item = (claims: object) => ({ entities: { Q1: { claims } } }) as never;
    const schaerbeek = item({
      P6375: [claim("Place Princesse Élisabeth", "fr"), claim("Prinses Elisabethplein", "nl")],
    });
    expect(parseWikidataContact(schaerbeek, "nl").address).toBe("Prinses Elisabethplein");
    expect(parseWikidataContact(schaerbeek, "de").address).toBe("Place Princesse Élisabeth");
    expect(
      parseWikidataContact(
        item({
          P6375: [
            claim("Old Street 1", "en", "deprecated"),
            claim("Stationsplein", "nl"),
            claim("Stationsplein 41<br />2515BV Den Haag", "nl", "preferred"),
          ],
          P1329: [{ mainsnak: { datavalue: { value: "call us!" } } }],
        }),
        "en",
      ),
    ).toEqual({ address: "Stationsplein 41, 2515BV Den Haag" });
  });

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
        {
          thumburl: `https://upload.wikimedia.org/${title}`,
          thumbwidth: w,
          thumbheight: h,
          extmetadata: { LicenseShortName: { value: "CC0" } },
        },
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
    expect(wd.description).toEqual({ text: "deutsche Bierbrauerei", lang: "de" });
    expect(wd.wikipedia?.lang).toBe("de");
    // Früh's item has no address or phone
    expect(parseWikidataContact(fixture("wikidata-entity.json"), "de")).toEqual({});
    const summary = parseWikipediaSummary(fixture("wikipedia-summary.json"));
    expect(summary?.text).toMatch(/Kölner Bierbrauerei/);
    expect(summary?.text.length).toBeLessThanOrEqual(330);
    expect(parseWikipediaTag("de:Cölner Hofbräu Früh")).toEqual({
      lang: "de",
      title: "Cölner Hofbräu Früh",
    });
  });

  it("picks the article in the UI language, then English, then the OSM tag's", () => {
    expect(textLanguages("fr", "de")).toEqual(["fr", "en", "de", "nl"]);
    expect(textLanguages("en")).toEqual(["en", "de", "nl", "fr"]);
    // Früh (Köln): articles in en, de, nl
    const frueh = fixture("wikidata-entity.json");
    expect(parseWikidata(frueh, "nl", "de").wikipedia?.lang).toBe("nl");
    expect(parseWikidata(frueh, "fr", "de").wikipedia?.lang).toBe("en");
    expect(parseWikidata(frueh, "fr").wikipedia?.lang).toBe("en");
    // Curry 36 (Berlin): only a German (and a Chinese) article, descriptions in de and en
    const curry = fixture("wikidata-entity-curry36.json");
    for (const lang of ["en", "de", "nl", "fr"]) {
      expect(parseWikidata(curry, lang, "de").wikipedia).toEqual({ lang: "de", title: "Curry 36" });
    }
    expect(parseWikidata(curry, "en").description).toEqual({
      text: "takeaway in Berlin",
      lang: "en",
    });
    expect(parseWikidata(curry, "de").description?.lang).toBe("de");
    // no French description: the English one, never the German one for a French reader
    expect(parseWikidata(curry, "fr").description?.lang).toBe("en");
    // a tag in another wiki: its own language comes before the region's
    expect(parseWikidata(curry, "fr", "zh").wikipedia?.lang).toBe("zh");
    // a wiki whose code has a dash: its sitelink key has an underscore
    const dashed = { entities: { Q1: { sitelinks: { be_x_oldwiki: { title: "Мінск" } } } } };
    expect(parseWikidata(dashed, "fr", "be-x-old").wikipedia).toEqual({
      lang: "be-x-old",
      title: "Мінск",
    });
    expect(wikiLanguageTag("be-x-old")).toBe("be-tarask");
    expect(wikiLanguageTag("de")).toBe("de");
    expect(wikiLanguageTag("als")).toBe("gsw");
  });

  it("takes an article's lead image only if it is a photo on Commons", () => {
    expect(wikipediaSummaryImage(fixture("wikipedia-summary-geisingen.json"))).toBe(
      "File:Geisingen (Pfronstetten) Nachtaufnahme.jpg",
    );
    expect(wikipediaSummaryItem(fixture("wikipedia-summary-geisingen.json"))).toBe("Q130324180");
    // Früh's lead image is its wordmark (an SVG)
    expect(wikipediaSummaryImage(fixture("wikipedia-summary.json"))).toBeUndefined();
    // a locator map, and a file uploaded to one Wikipedia only (not on Commons)
    expect(
      wikipediaSummaryImage({
        originalimage: {
          source: "https://upload.wikimedia.org/wikipedia/commons/1/1e/Neub%C3%B6rger_in_EL.svg",
        },
      }),
    ).toBeUndefined();
    expect(
      wikipediaSummaryImage({
        originalimage: { source: "https://upload.wikimedia.org/wikipedia/de/a/ab/Ort.jpg" },
      }),
    ).toBeUndefined();
    expect(wikipediaSummaryImage({})).toBeUndefined();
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

describe("photos found by name, structured data and OSM's panoramax tag", () => {
  it("knows when a Commons file's title names the place", () => {
    expect(titleNamesPlace("Heinemann", "File:Düsseldorf, Konditorei Heinemann (2019).jpg")).toBe(
      true,
    );
    expect(titleNamesPlace("Café Schmidt", "File:Café_Schmidt_in_der_Bertoldstraße.jpg")).toBe(
      true,
    );
    // the type word has to be there too: shops are named after their street or square
    expect(titleNamesPlace("Apotheke am Neumarkt", "File:Neumarkt, Köln, Blick-49070.jpg")).toBe(
      false,
    );
    expect(titleNamesPlace("Paul-Lincke-Apotheke", "File:Kreuzberg Paul-Lincke-Ufer 02.jpg")).toBe(
      false,
    );
    expect(titleNamesPlace("Gürzenich-Apotheke", "File:Gürzenich-Apotheke Köln-5588.jpg")).toBe(
      true,
    );
    // articles don't count
    expect(titleNamesPlace("La Brouette", "File:Bruxelles - Maison de la Brouette - 05c.jpg")).toBe(
      true,
    );
    // one of two names is enough
    expect(titleNamesPlace("Le Paon - De Pauw", "File:Brussel De Pauw 2014.jpg")).toBe(true);
    // a name with nothing of its own, or too short, finds nothing
    expect(titleNamesPlace("Bakery Cafe", "File:Bakery Cafe Amsterdam.jpg")).toBe(false);
    expect(titleNamesPlace("On and On", "File:Session Focused on Ukraine.jpg")).toBe(false);
    expect(titleNamesPlace("Jumbo", "File:Supermarché Jumbo Jodenbreestraat.jpg")).toBe(true);
    expect(titleNamesPlace("Bar 12", "File:Bar 12 Köln.jpg")).toBe(false);
    expect(titleNamesPlace("Curry 36", "File:Berlin - U-Bahnhof Mehringdamm.jpg")).toBe(false);
    expect(titleNamesPlace("Curry 36", "File:Curry 36 Berlin-Kreuzberg 2008.jpg")).toBe(true);
    // nothing to look for: a dropped pin's coordinates, a type word alone
    expect(nameCanMatch("50.93700, 6.94870")).toBe(false);
    expect(nameCanMatch("Restaurant")).toBe(false);
    expect(nameCanMatch("Bar 12")).toBe(false);
    expect(nameCanMatch("Le Paon - De Pauw")).toBe(true);
    expect(nameCanMatch("Heinemann")).toBe(true);
    // a word inside another word doesn't count
    expect(titleNamesPlace("Dom Apotheke", "File:Domplatte Köln Apotheke.jpg")).toBe(false);
  });

  it("only keeps Commons files whose full credit fits the gallery", () => {
    const page = (license: string, extra = {}) => ({
      title: "File:Photo.jpg",
      imageinfo: [
        {
          thumburl: "https://upload.wikimedia.org/a/960px-x.jpg",
          extmetadata: {
            Artist: { value: "<b>A. Author</b>" },
            LicenseShortName: { value: license },
            ...extra,
          },
        },
      ],
    });
    const pages = [
      page("FAL"),
      page("GFDL"),
      page("Attribution"),
      page(""),
      page("CC BY-NC 4.0"),
      page("CC BY 3.0", {
        LicenseUrl: { value: "https://creativecommons.org/licenses/by/3.0/de/" },
      }),
      // Commons 117653129 and 21956342 put a specific credit or a required link in
      // Permission. Even a linkable CC licence doesn't tell us how to honour that.
      page("CC BY 4.0", { Permission: { value: "Credit A. Author, Wikipedia" } }),
      page("CC BY 4.0", { Attribution: { value: '<a href="https://example.org">A. Author</a>' } }),
      page("CC BY 4.0", { Artist: { value: "A. Author<br>B. Author" } }),
      page("CC BY 4.0", { Artist: { value: "A".repeat(41) } }),
      page("CC BY 4.0", { Credit: { value: "Credit the archive too" } }),
      page("CC BY 4.0"),
      page("CC0", {
        Artist: undefined,
        LicenseUrl: { value: "http://creativecommons.org/publicdomain/zero/1.0/deed.en" },
      }),
    ];
    expect(parseCommonsImageInfo({ query: { pages } }).map((p) => [p.license, p.author])).toEqual([
      ["CC BY 4.0", "A. Author"],
      ["CC0", undefined],
    ]);
  });

  it("reads Commons search and geosearch answers", () => {
    expect(parseCommonsSearch(fixture("commons-search-depicts.json"))).toEqual([
      "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
    ]);
    const near = parseCommonsGeosearch(fixture("commons-geosearch.json"));
    expect(near.length).toBeGreaterThan(3);
    expect(near.every((f) => /\.jpe?g$/i.test(f.title))).toBe(true);
    expect(near[0]?.dist).toBeLessThanOrEqual(near[1]?.dist ?? 0);
  });

  it("takes the pictures an OSM panoramax tag links to as photos of the place", () => {
    expect(
      panoramaxIdsFromTag(
        "67AB28C4-7150-4f7b-8a3e-c4020f33aaef; not-an-id;67ab28c4-7150-4f7b-8a3e-c4020f33aaef",
      ),
    ).toEqual(["67ab28c4-7150-4f7b-8a3e-c4020f33aaef"]);
    const [photo, ...rest] = parsePanoramaxTagged(fixture("panoramax-tagged.json"), [
      "67ab28c4-7150-4f7b-8a3e-c4020f33aaef",
    ]);
    expect(rest).toEqual([]);
    expect(photo).toMatchObject({
      kind: "photo",
      via: "osm",
      source: "Panoramax",
      license: "CC BY-SA 4.0",
      // the person, not MapComplete's account it was uploaded through
      author: "Robot8A",
    });
    expect(photo?.smallSrc).toMatch(/\/thumb\.jpg$/);
  });

  it("skips NC and ND pictures and keeps the remaining Panoramax pictures in tag order", () => {
    const picture = (id: string, license?: string) => ({
      id,
      properties: { license },
      assets: { sd: { href: `https://panoramax.ign.fr/${id}.jpg` } },
    });
    for (const license of ["CC-BY-NC-4.0", "CC-BY-ND-4.0", "CC-BY-NC-SA-4.0"]) {
      const features = [picture("a"), picture("b", license), picture("c", "CC-BY-SA-4.0")];
      const photos = parsePanoramaxTagged({ features }, ["c", "b", "a"]);
      expect(photos.map((p) => p.src)).toEqual([
        "https://panoramax.ign.fr/c.jpg",
        "https://panoramax.ign.fr/a.jpg",
      ]);
    }
  });

  it("retries a Commons search that is too busy once", async () => {
    let calls = 0;
    const busy = { error: { code: "cirrussearch-too-busy-error" } };
    const ok = { query: { search: [] } };
    expect(await commonsSearch("u", async () => (++calls === 1 ? busy : ok), 1)).toEqual(ok);
    expect(calls).toBe(2);
    await expect(commonsSearch("u", async () => busy, 1)).rejects.toThrow(/busy/);
    // another error (also with a 200): not an empty answer
    const backend = { error: { code: "cirrussearch-backend-error" } };
    await expect(commonsSearch("u", async () => backend, 1)).rejects.toThrow(/backend-error/);
  });

  it("keeps a Commons search answer for other languages of the place, titles only", async () => {
    let asked = 0;
    const fetchJson = async () => {
      asked += 1;
      return {
        batchcomplete: "",
        query: {
          geosearch: [
            { pageid: 1, ns: 6, title: "File:Dom.jpg", lat: 1, lon: 2, dist: 12.5, primary: "" },
            { pageid: 2, ns: 6, title: "File:Plan.svg", lat: 1, lon: 2, dist: 3, primary: "" },
          ],
        },
      };
    };
    const first = await cachedSearch("geo-u", fetchJson);
    expect(first).toEqual({ query: { geosearch: [{ title: "File:Dom.jpg", dist: 12.5 }] } });
    expect(await cachedSearch("geo-u", fetchJson)).toEqual(first);
    expect(asked).toBe(1);
    // a few days later: asked again
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 4 * 24 * 3600_000);
    await cachedSearch("geo-u", fetchJson);
    expect(asked).toBe(2);
    // a failed one isn't kept
    const down = async () => {
      throw new Error("commons down");
    };
    await expect(cachedSearch("geo-v", down)).rejects.toThrow(/down/);
    expect(await cachedSearch("geo-v", fetchJson)).toEqual(first);
  });

  it("keeps a search answer that came after its card stopped waiting", async () => {
    let release = () => {};
    let got: unknown;
    const late = commonsSearch(
      "slow-u",
      () =>
        new Promise<unknown>((resolve) => {
          release = () => resolve({ query: { search: [] } });
        }),
      1,
      20,
      (json) => {
        got = json;
      },
    );
    await expect(late).rejects.toThrow(/too late/);
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(got).toEqual({ query: { search: [] } });
  });

  it("asks Commons once for a search two cards want at the same time", async () => {
    let asked = 0;
    const fetchJson = async () => {
      asked += 1;
      return { query: { search: [{ ns: 6, title: "File:A.jpg" }] } };
    };
    const [a, b] = await Promise.all([
      cachedSearch("same-u", fetchJson),
      cachedSearch("same-u", fetchJson),
    ]);
    expect(asked).toBe(1);
    expect(a).toEqual({ query: { search: [{ title: "File:A.jpg" }] } });
    expect(b).toEqual(a);
  });

  it("keeps no search answer that isn't one, and at most 500", async () => {
    // an error page or an HTTP error: a failed search, asked again
    await expect(cachedSearch("odd-u", async () => undefined)).rejects.toThrow(/no answer/);
    let asked = 0;
    const fetchJson = async () => {
      asked += 1;
      return { query: { search: [] } };
    };
    await cachedSearch("odd-u", fetchJson);
    expect(asked).toBe(1);
    for (let i = 0; i < 500; i++) await cachedSearch(`many-${i}`, fetchJson);
    // the oldest one went out for the 501st
    await cachedSearch("odd-u", fetchJson);
    expect(asked).toBe(502);
    await cachedSearch("many-499", fetchJson);
    expect(asked).toBe(502);
  });

  it("lets only a few Commons searches wait", async () => {
    let release = () => {};
    const slow = () =>
      new Promise<unknown>((resolve) => {
        release = () => resolve({});
      });
    const waiting = [1, 2, 3, 4].map(() => commonsSearch("u", slow, 1));
    await expect(commonsSearch("u", slow, 1)).rejects.toThrow(/queue full/);
    for (const w of waiting) {
      await new Promise((r) => setTimeout(r, 0));
      release();
      await w;
    }
  });

  it("gives up on a Commons search that waited past its deadline, without asking", async () => {
    let release = () => {};
    const first = commonsSearch(
      "a",
      () =>
        new Promise<unknown>((resolve) => {
          release = () => resolve({});
        }),
      1,
      1000,
    );
    let asked = false;
    const late = commonsSearch(
      "b",
      async () => {
        asked = true;
        return {};
      },
      1,
      20,
    );
    await expect(late).rejects.toThrow(/too late/);
    release();
    await first;
    await new Promise((r) => setTimeout(r, 5));
    expect(asked).toBe(false);
  });

  it("doesn't show a tagged Panoramax picture again as a street view", () => {
    const search = { features: [{ id: "a" }, { id: "b" }] };
    expect(withoutTagged(search, ["a"]).features?.map((f) => f.id)).toEqual(["b"]);
    expect(withoutTagged(search, [])).toBe(search);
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
  it.each(["wikidata", "article"])(
    "serves the credited %s photo and description while the search adds to the gallery",
    async (via) => {
      let finish!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const requests: string[] = [];
      const app = createApp({
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        images: {} as never,
        fetchJson: async (url) => {
          requests.push(url);
          if (url.includes("list=search")) {
            await gate;
            return fixture("commons-search-depicts.json");
          }
          if (url.includes("prop=imageinfo")) {
            const titles = new URL(url).searchParams.get("titles")?.split("|");
            const { query } = fixture("commons-imageinfo.json") as {
              query: { pages: { title: string }[] };
            };
            return { query: { pages: query.pages.filter((p) => titles?.includes(p.title)) } };
          }
          if (via === "article" && url.includes("wikidata.org")) {
            const item = fixture("wikidata-entity.json") as {
              entities: Record<string, { claims: { P18?: unknown } }>;
            };
            for (const entity of Object.values(item.entities)) delete entity.claims.P18;
            return item;
          }
          if (via === "article" && url.includes("wikipedia.org")) {
            return {
              extract: "A brewery in Cologne.",
              originalimage: {
                source:
                  "https://upload.wikimedia.org/wikipedia/commons/a/ab/Früh_Brauhaus_Köln_-_Am_Hof_12_und_14_(4626-28).jpg",
              },
            };
          }
          return answer({
            "wikidata.org": "wikidata-entity.json",
            "panoramax.xyz": "panoramax-search.json",
            "wikipedia.org": "wikipedia-summary.json",
          })(url);
        },
      });
      const url = `/v1/media?lat=${FRUEH[1]}&lon=${FRUEH[0]}&wikidata=Q153852&lang=nl&name=Früh-${via}`;
      const options = { headers: { Prefer: "respond-async" } };
      const early = await app.request(url, options);
      const card = (await early.json()) as PlaceMediaResponse;
      const rest = app.request(url);
      finish();
      const full = await rest;
      const media = (await full.json()) as PlaceMediaResponse;
      expect(early.status).toBe(202);
      expect(early.headers.get("cache-control")).toBe("no-store");
      expect(card.description).toMatchObject({ source: "Wikipedia" });
      expect(card.description).toEqual(media.description);
      expect(card.photos).toEqual([media.photos[0]]);
      expect(card.photos[0]).toMatchObject({
        via,
        author: expect.any(String),
        license: expect.any(String),
        url: expect.stringMatching(/^\/api\/places\/v1\/image\//),
      });
      expect(media.photos[1]?.via).toBe("depicts");
      expect(full.status).toBe(200);
      expect(full.headers.get("cache-control")).toBe("public, max-age=3600");
      const cached = await app.request(url, options);
      expect(cached.status).toBe(200);
      expect(await cached.json()).toEqual(media);
      expect(requests.filter((u) => u.includes("list=search"))).toHaveLength(1);
      expect(
        requests.flatMap((u) => new URL(u).searchParams.get("titles")?.split("|") ?? []),
      ).toEqual([
        "File:Früh Brauhaus Köln - Am Hof 12 und 14 (4626-28).jpg",
        "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
      ]);
    },
  );

  describe("a search that ends while the first photo's credit is on its way", () => {
    /**
     * The search answers only once Commons was asked for the first photo; the first photo's
     * credit only after the search's answer went through.
     */
    const service = (found: string) => {
      const batches: string[][] = [];
      let creditAsked!: () => void;
      const asked = new Promise<void>((resolve) => {
        creditAsked = resolve;
      });
      const app = createApp({
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        images: {} as never,
        limits: {
          lookups: new RateLimiter(1, 0.001, true),
          tiles: new RateLimiter(1, 0.001, true),
          charging: new RateLimiter(1, 0.001, true),
        },
        fetchJson: async (url) => {
          if (url.includes("list=search")) {
            await asked;
            return found ? fixture(found) : { query: { search: [] } };
          }
          if (url.includes("prop=imageinfo")) {
            const titles = new URL(url).searchParams.get("titles")?.split("|") ?? [];
            batches.push(titles);
            creditAsked();
            await new Promise<void>((resolve) => setImmediate(resolve));
            const { query } = fixture("commons-imageinfo.json") as {
              query: { pages: { title: string }[] };
            };
            return { query: { pages: query.pages.filter((p) => titles.includes(p.title)) } };
          }
          return answer({
            "wikidata.org": "wikidata-entity.json",
            "panoramax.xyz": "panoramax-search.json",
            "wikipedia.org": "wikipedia-summary.json",
          })(url);
        },
      });
      return { app, batches };
    };
    const url = (name: string) =>
      `/v1/media?lat=${FRUEH[1]}&lon=${FRUEH[0]}&wikidata=Q153852&lang=nl&name=${name}`;
    const headers = { "x-client-ip": "203.0.113.5" };
    const card = { headers: { ...headers, Prefer: "respond-async" } };

    it("answers early when the files it found take a second request", async () => {
      const { app, batches } = service("commons-search-depicts.json");
      const early = await app.request(url("late-found"), card);
      expect(early.status).toBe(202);
      const first = (await early.json()) as PlaceMediaResponse;
      const full = await app.request(url("late-found"), { headers });
      const media = (await full.json()) as PlaceMediaResponse;
      expect(first.photos).toEqual([media.photos[0]]);
      expect(media.photos[1]?.via).toBe("depicts");
      expect(batches).toHaveLength(2);
    });

    it("sends one full answer when it found nothing more", async () => {
      const { app, batches } = service("");
      expect((await app.request(url("late-empty"), card)).status).toBe(200);
      expect(batches).toHaveLength(1);
    });

    it("counts the card's two requests as one lookup, once", async () => {
      // (the client may ask one: the second request would be refused)
      const { app } = service("commons-search-depicts.json");
      expect((await app.request(url("late-paid"), card)).status).toBe(202);
      // another place isn't paid for
      expect((await app.request(url("late-other"), { headers })).status).toBe(429);
      expect((await app.request(url("late-paid"), { headers })).status).toBe(200);
      expect((await app.request(url("late-paid"), { headers })).status).toBe(429);
    });
  });

  it("asks for all photos at once for a client that takes no early answer", async () => {
    const batches: string[][] = [];
    await getMedia(
      { lat: FRUEH[1], lon: FRUEH[0], wikidata: "Q153852", lang: "nl", name: "at-once" },
      {
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        fetchJson: async (url) => {
          if (url.includes("list=search")) {
            // Let the other, immediately answered sources finish first.
            await new Promise<void>((resolve) => setImmediate(resolve));
            return fixture("commons-search-depicts.json");
          }
          if (url.includes("prop=imageinfo")) {
            batches.push(new URL(url).searchParams.get("titles")?.split("|") ?? []);
          }
          return answer({
            "wikidata.org": "wikidata-entity.json",
            "panoramax.xyz": "panoramax-search.json",
            "wikipedia.org": "wikipedia-summary.json",
            "prop=imageinfo": "commons-imageinfo.json",
          })(url);
        },
      },
    );
    expect(batches).toEqual([
      [
        "File:Früh Brauhaus Köln - Am Hof 12 und 14 (4626-28).jpg",
        "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
      ],
    ]);
  });

  it("requests image metadata while the place's street photos are still loading", async () => {
    const events: string[] = [];
    const media = await getMedia(
      {
        lat: FRUEH[1],
        lon: FRUEH[0],
        image: "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
        lang: "de",
      },
      {
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        fetchJson: async (url) => {
          if (url.includes("panoramax.xyz/api/search?bbox=")) {
            events.push("street");
            await new Promise<void>((resolve) => setImmediate(resolve));
            events.push("street done");
            return fixture("panoramax-search.json");
          }
          if (url.includes("prop=imageinfo")) {
            events.push("metadata");
            return fixture("commons-imageinfo.json");
          }
          throw new Error(`unexpected ${url}`);
        },
      },
    );
    expect(events).toEqual(["street", "metadata", "street done"]);
    expect(media.photos[0]?.via).toBe("osm");
    expect(media.photos.at(-1)?.source).toBe("Panoramax");
  });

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

  it("answers a list row briefly: a thumbnail and one line, no street photos", async () => {
    const fetched: string[] = [];
    const media = await getMedia(
      // a position and a name too (they must not lead to a Panoramax or a Commons search)
      {
        lat: FRUEH[1] + 0.001,
        lon: FRUEH[0],
        wikidata: "Q153852",
        name: "Früh am Dom",
        lang: "de",
        brief: true,
      },
      {
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        fetchJson: async (url) => {
          fetched.push(url);
          if (url.includes("wikidata.org")) return fixture("wikidata-entity.json");
          if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
          if (url.includes("wikipedia.org")) return fixture("wikipedia-summary.json");
          throw new Error(`unexpected ${url}`);
        },
      },
    );
    const fields = fetched.flatMap(
      (u) => new URL(u).searchParams.get("iiextmetadatafilter")?.split("|") ?? [],
    );
    expect(fields).toEqual(
      expect.arrayContaining(["Artist", "LicenseShortName", "Permission", "Attribution", "Credit"]),
    );
    // the item has a picture of its own: no article needed for a lead image
    expect(fetched.some((u) => /panoramax|wikivoyage|wikipedia/.test(u))).toBe(false);
    // Commons searches go one at a time: 8 rows would hold up a place card
    expect(fetched.some((u) => /list=(search|geosearch)/.test(u))).toBe(false);
    expect(media.incomplete).toBeUndefined();
    const photo = media.photos[0];
    expect(photo?.source).toBe("Wikimedia Commons");
    const thumb = new URL(photo?.thumbUrl ?? "", "http://x").searchParams.get("src") ?? "";
    expect(thumb).toMatch(/\/120px-/);
    expect(media.summary).toMatch(/^[A-ZÄÖÜ]/);
  });

  it("keeps no answer that lacks a source that didn't answer", async () => {
    let wikidataUp = false;
    let asked = 0;
    const deps = {
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url: string) => {
        if (url.includes("wikidata.org")) {
          asked += 1;
          if (!wikidataUp) throw new Error("HTTP 503");
          return fixture("wikidata-entity.json");
        }
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
        throw new Error(`unexpected ${url}`);
      },
    };
    const q = { wikidata: "Q153852", lang: "nl", brief: true };
    const first = await getMedia(q, deps);
    expect(first.incomplete).toBe(true);
    expect(first.photos).toEqual([]);
    wikidataUp = true;
    // kept a few minutes only (not the day of a complete answer)
    expect((await getMedia(q, deps)).incomplete).toBe(true);
    expect(asked).toBe(1);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    const second = await getMedia(q, deps);
    expect(asked).toBe(2);
    expect(second.incomplete).toBeUndefined();
    expect(second.photos.length).toBeGreaterThan(0);
  });

  it("omits a CC BY-SA photo with only Own work as credit from rows and cards", async () => {
    const info = fixture("commons-imageinfo.json") as {
      query: { pages: Array<{ imageinfo?: Array<{ extmetadata?: Record<string, unknown> }> }> };
    };
    const noArtist = structuredClone(info);
    for (const page of noArtist.query.pages)
      for (const ii of page.imageinfo ?? []) {
        if (ii.extmetadata) {
          delete ii.extmetadata.Artist;
          ii.extmetadata.Credit = { value: "Own work" };
        }
      }
    const deps = (brief: boolean) => ({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url: string) => {
        if (url.includes("wikidata.org")) return fixture("wikidata-entity.json");
        if (url.includes("prop=imageinfo")) return noArtist;
        if (url.includes("wikipedia.org") && !brief) return fixture("wikipedia-summary.json");
        throw new Error(`unexpected ${url}`);
      },
    });
    const row = await getMedia({ wikidata: "Q153852", lang: "it", brief: true }, deps(true));
    expect(row.photos).toEqual([]);
    const card = await getMedia({ wikidata: "Q153852", lang: "it" }, deps(false));
    expect(card.photos).toEqual([]);
  });

  it("asks again after a body that stalls or a block, keeps a missing article", async () => {
    const answers: Record<string, () => unknown> = {
      Q901: () => ({
        ok: true,
        status: 200,
        text: () => Promise.reject(new DOMException("deadline", "TimeoutError")),
      }),
      Q902: () => ({ ok: false, status: 403, text: async () => "" }),
      Q903: () => ({ ok: false, status: 404, text: async () => "" }),
    };
    vi.stubGlobal("fetch", async (url: string) => {
      const id = Object.keys(answers).find((k) => url.includes(k));
      return id ? answers[id]?.() : { ok: false, status: 500, text: async () => "" };
    });
    try {
      const deps = { userAgent: "test", secret: "s", publicPrefix: "/p" };
      const media = (id: string) => getMedia({ wikidata: id, lang: "da", brief: true }, deps);
      expect((await media("Q901")).incomplete).toBe(true);
      expect((await media("Q902")).incomplete).toBe(true);
      expect((await media("Q903")).incomplete).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks Wikimedia once for the same place asked twice at once", async () => {
    let asked = 0;
    const deps = {
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      fetchJson: async (url: string) => {
        if (url.includes("wikidata.org")) {
          asked += 1;
          return fixture("wikidata-entity.json");
        }
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
        throw new Error(`unexpected ${url}`);
      },
    };
    const q = { wikidata: "Q153852", lang: "sv", brief: true };
    const answers = await Promise.all([1, 2, 3, 4].map(() => getMedia(q, deps)));
    expect(asked).toBe(1);
    expect(answers[3]).toBe(answers[0]);
  });

  it("gives a list row no line in another language", async () => {
    const media = await getMedia(
      { wikidata: "Q153852", lang: "fr", brief: true },
      {
        userAgent: "test",
        secret: "s",
        publicPrefix: "/api/places",
        fetchJson: async (url) => {
          if (url.includes("wikidata.org")) return fixture("wikidata-entity.json");
          if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
          throw new Error(`unexpected ${url}`);
        },
      },
    );
    expect(media.photos.length).toBeGreaterThan(0);
    expect(media.summary).toBeUndefined();
  });

  const answer =
    (responses: Record<string, string>, fetched: string[] = []) =>
    async (url: string) => {
      fetched.push(url);
      const name = Object.entries(responses).find(([k]) => url.includes(k))?.[1];
      if (!name) throw new Error(`unexpected ${url}`);
      return fixture(name);
    };

  it("shows the article's lead image when the Wikidata item has none", async () => {
    // Geisingen (Pfronstetten), OSM node with wikidata=Q130324180 (no P18)
    const fetched: string[] = [];
    const media = await getMedia(
      { wikidata: "Q130324180", wikipedia: "de:Geisingen (Pfronstetten)", lang: "de" },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: answer(
          {
            "wikidata.org": "wikidata-entity-geisingen.json",
            "prop=imageinfo": "commons-imageinfo-geisingen.json",
            "wikipedia.org": "wikipedia-summary-geisingen.json",
          },
          fetched,
        ),
      },
    );
    const asked = fetched.find((u) => u.includes("prop=imageinfo")) ?? "";
    expect(new URL(asked).searchParams.get("titles")).toBe(
      "File:Geisingen (Pfronstetten) Nachtaufnahme.jpg",
    );
    // the summary of the tagged article is fetched once, not again for Wikidata's sitelink
    expect(fetched.filter((u) => u.includes("wikipedia.org"))).toHaveLength(1);
    expect(media.photos).toHaveLength(1);
    expect(media.photos[0]?.source).toBe("Wikimedia Commons");
    expect(media.photos[0]?.author).toBe("Johannes 306");
    expect(media.photos[0]?.sourceUrl).toMatch(/Geisingen_\(Pfronstetten\)_Nachtaufnahme\.jpg$/);
    expect(media.description?.source).toBe("Wikipedia");
  });

  it("finds the Wikidata item of a place tagged with a wikipedia article only", async () => {
    const fetched: string[] = [];
    const media = await getMedia(
      { wikipedia: "de:Cölner Hofbräu Früh", lang: "de" },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: answer(
          {
            "wikidata.org": "wikidata-entity.json",
            "prop=imageinfo": "commons-imageinfo.json",
            "wikipedia.org": "wikipedia-summary.json",
          },
          fetched,
        ),
      },
    );
    expect(fetched.some((u) => u.includes("/Special:EntityData/Q153852.json"))).toBe(true);
    const asked = fetched.find((u) => u.includes("prop=imageinfo")) ?? "";
    expect(new URL(asked).searchParams.get("titles")).toMatch(/^File:Früh Brauhaus/);
    // the item's P18, not the article's wordmark
    expect(media.photos[0]?.sourceUrl).toMatch(/Fr%C3%BCh_Brauhaus|Früh_Brauhaus/);
    expect(media.description?.source).toBe("Wikipedia");
  });

  it("keeps the Commons category in case Commons drops the lead image", async () => {
    const fetched: string[] = [];
    const media = await getMedia(
      {
        wikidata: "Q130324180",
        wikipedia: "de:Geisingen (Pfronstetten)",
        commons: "Category:Geisingen (Pfronstetten)",
        lang: "de",
      },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: answer(
          {
            "wikidata.org": "wikidata-entity-geisingen.json",
            categorymembers: "commons-category.json",
            "prop=imageinfo": "commons-imageinfo.json",
            "wikipedia.org": "wikipedia-summary-geisingen.json",
          },
          fetched,
        ),
      },
    );
    const titles =
      new URL(fetched.find((u) => u.includes("prop=imageinfo")) ?? "").searchParams.get("titles") ??
      "";
    // the lead image first, then the category's files
    expect(titles.split("|")[0]).toBe("File:Geisingen (Pfronstetten) Nachtaufnahme.jpg");
    expect(titles.split("|").length).toBeGreaterThan(1);
    // Commons answers without the lead image: the category's photos are still shown
    expect(media.photos.length).toBeGreaterThan(0);
  });

  const deps = (fetchJson: (url: string) => Promise<unknown>) => ({
    userAgent: "t",
    secret: "s",
    publicPrefix: "/p",
    fetchJson,
  });

  it("batches interior and night views with the cover only for a nearby item's card", async () => {
    const claim = (value: unknown, rank = "normal") => ({
      rank,
      mainsnak: { datavalue: { value } },
    });
    const claims = {
      P625: [claim({ latitude: 52.52, longitude: 13.4 })],
      P18: [claim("Cover.jpg")],
      P5775: [
        claim("Old.jpg", "deprecated"),
        claim("Cover.jpg"),
        claim("Hall.JPG"),
        claim("Inside.jpg"),
      ],
      P3451: [claim("Evening.jpg"), claim("Night.jpg", "preferred"), claim("Plan.svg")],
    };
    const batches: string[][] = [];
    const service = deps(async (url) => {
      if (url.includes("wikidata.org")) return { entities: { Q154563: { claims } } };
      if (url.includes("list=search")) return { query: { search: [{ title: "File:Hall.JPG" }] } };
      if (url.includes("prop=imageinfo")) {
        const titles = new URL(url).searchParams.get("titles")?.split("|") ?? [];
        batches.push(titles);
        const info = {
          thumburl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/photo.jpg",
          extmetadata: { Artist: { value: "Author" }, LicenseShortName: { value: "CC BY 4.0" } },
        };
        const other = { ...info, extmetadata: { LicenseShortName: { value: "Attribution" } } };
        const hall = { ...info, extmetadata: { LicenseShortName: { value: "Public domain" } } };
        return {
          query: {
            pages: titles.map((title) => ({
              title,
              imageinfo: [
                title === "File:Evening.jpg" ? other : title === "File:Hall.JPG" ? hall : info,
              ],
            })),
          },
        };
      }
      return {};
    });
    const query = { wikidata: "Q154563", lang: "de", lat: 52.52, lon: 13.4 };
    const card = await getMedia(query, service);
    expect(card.photos).toHaveLength(4);
    expect(card.photos[1]).toMatchObject({ via: "depicts", license: "Public domain" });
    expect(card.photos[2]).toMatchObject({
      via: "wikidata",
      author: "Author",
      license: "CC BY 4.0",
    });
    await getMedia({ ...query, lat: 50 }, service);
    await getMedia({ ...query, brief: true }, service);
    expect(batches).toEqual([
      ["File:Cover.jpg", "File:Hall.JPG", "File:Inside.jpg", "File:Night.jpg", "File:Evening.jpg"],
      ["File:Cover.jpg"],
      ["File:Cover.jpg"],
    ]);
  });

  it("names the language of a description that isn't in the UI language", async () => {
    // Curry 36, Berlin (OSM node 1092212364): no article in English, Dutch or French
    for (const lang of ["en", "de", "nl", "fr"]) {
      const fetched: string[] = [];
      const media = await getMedia(
        { wikidata: "Q1144909", wikipedia: "de:Curry 36", lang },
        deps(
          answer(
            {
              "wikidata.org": "wikidata-entity-curry36.json",
              "prop=imageinfo": "commons-imageinfo.json",
              "de.wikipedia.org": "wikipedia-summary-curry36.json",
            },
            fetched,
          ),
        ),
      );
      expect(media.description).toMatchObject({ source: "Wikipedia", lang: "de" });
      expect(media.description?.text).toMatch(/^Curry 36 ist ein/);
      expect(media.description?.url).toBe("https://de.wikipedia.org/wiki/Curry_36");
      // the tagged article is asked for once, not again for its sitelink
      expect(fetched.filter((u) => u.includes("wikipedia.org"))).toHaveLength(1);
    }
  });

  /** A page summary as Wikipedia's REST API answers it. */
  const page = (lang: string, title: string, extract: string, image?: string) => ({
    type: "standard",
    extract,
    content_urls: { desktop: { page: `https://${lang}.wikipedia.org/wiki/${title}` } },
    ...(image ? { originalimage: { source: image } } : {}),
  });

  it("prefers the English article to the OSM tag's in a fourth language", async () => {
    const media = await getMedia(
      { wikidata: "Q153852", wikipedia: "de:Cölner Hofbräu Früh", lang: "fr" },
      deps(async (url) => {
        if (url.includes("wikidata.org")) return fixture("wikidata-entity.json");
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
        if (url.startsWith("https://en.wikipedia.org/"))
          return page("en", "Früh", "Früh is a brewery in Cologne.");
        if (url.startsWith("https://de.wikipedia.org/")) return fixture("wikipedia-summary.json");
        throw new Error(`unexpected ${url}`);
      }),
    );
    expect(media.description).toMatchObject({
      text: "Früh is a brewery in Cologne.",
      url: "https://en.wikipedia.org/wiki/Früh",
      lang: "en",
    });
  });

  // Beaulieu (a restaurant in Doorwerth Castle): no P18; the Dutch article has a lead photo,
  // the English one none
  const beaulieu = {
    entities: {
      Q4877504: {
        sitelinks: {
          enwiki: { title: "Beaulieu, Doorwerth Castle" },
          nlwiki: { title: "Beaulieu, Kasteel Doorwerth" },
          nlwikivoyage: { title: "Doorwerth" },
        },
      },
    },
  };
  const LEAD = "https://upload.wikimedia.org/wikipedia/commons/a/ab/Kasteel_Doorwerth.jpg";
  const beaulieuQuery = {
    wikidata: "Q4877504",
    wikipedia: "nl:Beaulieu, Kasteel Doorwerth",
  };

  it("starts the article and travel guide while Commons still looks for extra photos", async () => {
    const started: string[] = [];
    const result = await getMedia(
      { wikidata: beaulieuQuery.wikidata, lang: "nl", lat: 51.97, lon: 5.81 },
      deps(async (url) => {
        if (url.includes("wikidata.org")) return beaulieu;
        if (url.includes("panoramax.xyz")) return { features: [] };
        if (url.includes("list=search")) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          started.push("photos done");
          return { query: { search: [] } };
        }
        if (url.includes("wikipedia.org")) {
          started.push("article");
          return page("nl", "Beaulieu", "Beaulieu was een restaurant.");
        }
        if (url.includes("wikivoyage.org")) {
          started.push("guide");
          return page("nl", "Doorwerth", "Doorwerth is een dorp.");
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    expect(started.at(-1)).toBe("photos done");
    expect(result.description?.text).toBe("Beaulieu was een restaurant.");
    expect(result.travel?.text).toBe("Doorwerth is een dorp.");
  });

  it("keeps the tagged article's lead photo when the picked one has none", async () => {
    const fetched: string[] = [];
    const media = await getMedia(
      { ...beaulieuQuery, lang: "fr" },
      deps(async (url) => {
        fetched.push(url);
        if (url.includes("wikidata.org")) return beaulieu;
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo-geisingen.json");
        if (url.includes("wikivoyage.org"))
          return page("nl", "Doorwerth", "Doorwerth is een dorp.");
        if (url.startsWith("https://en.wikipedia.org/"))
          return page("en", "Beaulieu", "Beaulieu was a restaurant.");
        if (url.startsWith("https://nl.wikipedia.org/"))
          return {
            ...page("nl", "Beaulieu", "Beaulieu was een restaurant.", LEAD),
            wikibase_item: "Q4877504",
          };
        throw new Error(`unexpected ${url}`);
      }),
    );
    expect(media.description).toMatchObject({ text: "Beaulieu was a restaurant.", lang: "en" });
    const titles = new URL(
      fetched.find((u) => u.includes("prop=imageinfo")) ?? "",
    ).searchParams.get("titles");
    expect(titles).toBe("File:Kasteel Doorwerth.jpg");
    expect(media.travel?.lang).toBe("nl");
  });

  it("asks Commons for both lead photos, the picked article's first", async () => {
    // the English lead is a JPEG Commons may drop (a map, a panorama): the Dutch one stays
    const fetched: string[] = [];
    await getMedia(
      // (coordinates of its own: not the cached answer of another test)
      { ...beaulieuQuery, lang: "de", lat: 51.9706, lon: 5.7895 },
      deps(async (url) => {
        fetched.push(url);
        if (url.includes("wikidata.org")) return beaulieu;
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo-geisingen.json");
        if (url.includes("wikivoyage.org"))
          return page("nl", "Doorwerth", "Doorwerth is een dorp.");
        if (url.startsWith("https://en.wikipedia.org/"))
          return page(
            "en",
            "Beaulieu",
            "Beaulieu was a restaurant.",
            "https://upload.wikimedia.org/wikipedia/commons/c/cd/Doorwerth_map.jpg",
          );
        if (url.startsWith("https://nl.wikipedia.org/"))
          return {
            ...page("nl", "Beaulieu", "Beaulieu was een restaurant.", LEAD),
            wikibase_item: "Q4877504",
          };
        throw new Error(`unexpected ${url}`);
      }),
    );
    const titles = new URL(
      fetched.find((u) => u.includes("prop=imageinfo")) ?? "",
    ).searchParams.get("titles");
    expect(titles).toBe("File:Doorwerth map.jpg|File:Kasteel Doorwerth.jpg");
  });

  it("gives a list row the tagged article's lead photo, in any language", async () => {
    const fetched: string[] = [];
    await getMedia(
      { ...beaulieuQuery, lang: "fr", brief: true },
      deps(async (url) => {
        fetched.push(url);
        if (url.includes("wikidata.org")) return beaulieu;
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo-geisingen.json");
        if (url.startsWith("https://nl.wikipedia.org/"))
          return {
            ...page("nl", "Beaulieu", "Beaulieu was een restaurant.", LEAD),
            wikibase_item: "Q4877504",
          };
        throw new Error(`unexpected ${url}`);
      }),
    );
    const titles = new URL(
      fetched.find((u) => u.includes("prop=imageinfo")) ?? "",
    ).searchParams.get("titles");
    expect(titles).toBe("File:Kasteel Doorwerth.jpg");
  });

  it("gives a list row the UI language's article's lead photo, as before", async () => {
    // an article in the UI language with a lead photo; the tagged German one has none
    const fetched: string[] = [];
    await getMedia(
      { wikidata: "Q5", wikipedia: "de:Ort", lang: "en", brief: true },
      deps(async (url) => {
        fetched.push(url);
        if (url.includes("wikidata.org"))
          return {
            entities: {
              Q5: { sitelinks: { enwiki: { title: "Place" }, dewiki: { title: "Ort" } } },
            },
          };
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo-geisingen.json");
        if (url.startsWith("https://en.wikipedia.org/"))
          return page("en", "Place", "A place.", LEAD);
        throw new Error(`unexpected ${url}`);
      }),
    );
    const titles = new URL(
      fetched.find((u) => u.includes("prop=imageinfo")) ?? "",
    ).searchParams.get("titles");
    expect(titles).toBe("File:Kasteel Doorwerth.jpg");
  });

  it("doesn't wait for the tagged article when the UI language's one wins", async () => {
    // Früh has an English article and a photo of its own: the German summary may never answer
    const media = await getMedia(
      { wikidata: "Q153852", wikipedia: "de:Cölner Hofbräu Früh", lang: "en" },
      deps(async (url) => {
        if (url.includes("wikidata.org")) return fixture("wikidata-entity.json");
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo.json");
        if (url.startsWith("https://en.wikipedia.org/"))
          return page("en", "Früh", "Früh is a brewery in Cologne.");
        if (url.startsWith("https://de.wikipedia.org/")) return new Promise(() => {});
        throw new Error(`unexpected ${url}`);
      }),
    );
    expect(media.description?.lang).toBe("en");
  });

  it("shows the tagged article when the picked one doesn't answer", async () => {
    const media = await getMedia(
      { ...beaulieuQuery, lang: "de" },
      deps(async (url) => {
        if (url.includes("wikidata.org")) return beaulieu;
        if (url.startsWith("https://nl.wikipedia.org/"))
          return {
            ...page("nl", "Beaulieu", "Beaulieu was een restaurant."),
            wikibase_item: "Q4877504",
          };
        throw new Error("down");
      }),
    );
    expect(media.description).toMatchObject({ text: "Beaulieu was een restaurant.", lang: "nl" });
    // and is asked again soon
    expect(media.incomplete).toBe(true);
  });

  it("keeps the tagged article about the place when the wikidata tag is another item", async () => {
    // wikipedia=de:Curry 36, but wikidata= an item with an English article (Früh)
    const fetched: string[] = [];
    const tags = { wikidata: "Q153852", wikipedia: "de:Curry 36" };
    const fetchJson = answer(
      {
        "wikidata.org": "wikidata-entity.json",
        "prop=imageinfo": "commons-imageinfo.json",
        "de.wikipedia.org": "wikipedia-summary-curry36.json",
        "fr.wikipedia.org": "wikipedia-summary.json",
      },
      fetched,
    );
    const fr = await getMedia({ ...tags, lang: "fr" }, deps(fetchJson));
    expect(fr.description?.url).toBe("https://de.wikipedia.org/wiki/Curry_36");
    expect(fetched.some((u) => u.startsWith("https://en.wikipedia.org/"))).toBe(false);
    // in the UI language the item's own article still wins (as before this check)
    const en = await getMedia(
      { ...tags, lang: "en" },
      deps(async (url) =>
        url.startsWith("https://en.wikipedia.org/")
          ? page("en", "Früh", "Früh is a brewery in Cologne.")
          : fetchJson(url),
      ),
    );
    expect(en.description).toMatchObject({ url: "https://en.wikipedia.org/wiki/Früh", lang: "en" });
  });

  it("keeps a tagged article in the UI language that the item doesn't link", async () => {
    // Curry 36's item has only a German article; the tag names an English one
    const fetched: string[] = [];
    const media = await getMedia(
      { wikidata: "Q1144909", wikipedia: "en:Curry 36", lang: "en" },
      deps(
        answer(
          {
            "wikidata.org": "wikidata-entity-curry36.json",
            "prop=imageinfo": "commons-imageinfo.json",
            "en.wikipedia.org": "wikipedia-summary.json",
          },
          fetched,
        ),
      ),
    );
    expect(fetched.filter((u) => u.includes("wikipedia.org"))).toEqual([
      "https://en.wikipedia.org/api/rest_v1/page/summary/Curry_36",
    ]);
    expect(media.description?.lang).toBe("en");
  });

  it("falls back to the Wikidata description, with its language", async () => {
    const media = await getMedia(
      { wikidata: "Q1144909", lang: "fr", lat: 52.4934, lon: 13.3879 },
      deps(async (url) => {
        if (url.includes("wikidata.org")) return fixture("wikidata-entity-curry36.json");
        throw new Error("down");
      }),
    );
    expect(media.description).toEqual({
      text: "Takeaway in Berlin",
      source: "Wikidata",
      url: "https://www.wikidata.org/wiki/Q1144909",
      license: "CC0",
      lang: "en",
    });
  });

  it("lets the browser keep an answer whose search was skipped minutes only", async () => {
    const app = createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/p",
      images: {} as never,
      fetchJson: async (url) => {
        if (/list=(search|geosearch)/.test(url)) throw new Error("too busy");
        return answer({
          "wikidata.org": "wikidata-entity.json",
          "prop=imageinfo": "commons-imageinfo.json",
          "panoramax.xyz": "panoramax-search.json",
          "wikipedia.org": "wikipedia-summary.json",
        })(url);
      },
    });
    const at = `lat=${FRUEH[1] + 0.005}&lon=${FRUEH[0]}&wikidata=Q153852&lang=en`;
    const res = await app.request(`/v1/media?${at}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("fetches the card's first photo ahead, in the size the card shows", async () => {
    const warmed: string[] = [];
    const app = createApp({
      userAgent: "t",
      secret: "s",
      publicPrefix: "/p",
      images: { warm: (src: string) => warmed.push(src) } as never,
      fetchJson: answer({
        "wikidata.org": "wikidata-entity.json",
        "prop=imageinfo": "commons-imageinfo.json",
        "panoramax.xyz": "panoramax-search.json",
        "wikipedia.org": "wikipedia-summary.json",
      }),
    });
    const at = `lat=${FRUEH[1] + 0.006}&lon=${FRUEH[0]}&wikidata=Q153852&lang=en`;
    const media = (await (await app.request(`/v1/media?${at}&hero=small`)).json()) as {
      photos: Array<{ url: string; smallUrl?: string }>;
    };
    const srcOf = (url: string | undefined) =>
      new URL(url ?? "", "http://x").searchParams.get("src");
    expect(warmed).toEqual([srcOf(media.photos[0]?.smallUrl)]);
    await app.request(`/v1/media?${at}&hero=full`);
    expect(warmed[1]).toBe(srcOf(media.photos[0]?.url));
    // a list row, or a client that doesn't say: nothing fetched ahead
    await app.request(`/v1/media?${at}`);
    expect(warmed).toHaveLength(2);
  });

  it("keeps an answer whose searches for extra photos failed, for an hour", async () => {
    let searches = 0;
    // (coordinates of its own: not the cached answer of another test)
    const q = {
      lat: FRUEH[1] + 0.003,
      lon: FRUEH[0],
      wikidata: "Q153852",
      name: "Früh",
      lang: "en",
    };
    const ask = () =>
      getMedia(q, {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: async (url) => {
          if (/list=(search|geosearch)/.test(url)) {
            searches += 1;
            throw new Error("too busy");
          }
          return answer({
            "wikidata.org": "wikidata-entity.json",
            "prop=imageinfo": "commons-imageinfo.json",
            "panoramax.xyz": "panoramax-search.json",
            "wikipedia.org": "wikipedia-summary.json",
          })(url);
        },
      });
    const media = await ask();
    // the item's own photo; the extras are left out, but not asked again in 5 minutes
    expect(media.photos.length).toBeGreaterThan(0);
    expect(media.incomplete).toBeUndefined();
    // (and the browser keeps it minutes only: the answer says so)
    expect(media.skipped).toBe(true);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 30 * 60_000);
    await ask();
    expect(searches).toBe(1);
    // an hour later: asked again (not after the day of a complete answer)
    vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60_000);
    await ask();
    expect(searches).toBe(2);
  });

  it("adds files that depict the item after its own picture", async () => {
    const fetched: string[] = [];
    await getMedia(
      { lat: FRUEH[1], lon: FRUEH[0], wikidata: "Q153852", lang: "en" },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: answer(
          {
            haswbstatement: "commons-search-depicts.json",
            "wikidata.org": "wikidata-entity.json",
            "prop=imageinfo": "commons-imageinfo.json",
            "panoramax.xyz": "panoramax-search.json",
            "wikipedia.org": "wikipedia-summary.json",
          },
          fetched,
        ),
      },
    );
    const search = new URL(fetched.find((u) => u.includes("list=search")) ?? "");
    // around the place's own position, not the one rounded for the cache key
    expect(search.searchParams.get("srsearch")).toBe(
      "haswbstatement:P180=Q153852 filemime:image/jpeg nearcoord:1km,50.94055,6.95665",
    );
    const titles = new URL(fetched.find((u) => u.includes("prop=imageinfo")) ?? "").searchParams
      .get("titles")
      ?.split("|");
    // the item's own picture (P18) first, then the file that depicts it
    expect(titles).toEqual([
      "File:Früh Brauhaus Köln - Am Hof 12 und 14 (4626-28).jpg",
      "File:Früh Brauhaus Köln - Am Hof 12 (4608-10).jpg",
    ]);
  });

  it("adds no files that depict a chain (an item without coordinates, or far away)", async () => {
    const run = async (dLat: number, p625: (claims: Record<string, unknown>) => void) => {
      const fetched: string[] = [];
      const chain = fixture("wikidata-entity.json") as {
        entities: Record<string, { claims: Record<string, unknown> }>;
      };
      for (const e of Object.values(chain.entities)) p625(e.claims);
      await getMedia(
        // (a position of its own: not the cached answer of another test)
        { lat: FRUEH[1] + dLat, lon: FRUEH[0], wikidata: "Q153852", lang: "en" },
        {
          userAgent: "t",
          secret: "s",
          publicPrefix: "/p",
          fetchJson: async (url) =>
            url.includes("wikidata.org")
              ? chain
              : answer(
                  {
                    haswbstatement: "commons-search-depicts.json",
                    "prop=imageinfo": "commons-imageinfo.json",
                    "panoramax.xyz": "panoramax-search.json",
                    "wikipedia.org": "wikipedia-summary.json",
                  },
                  fetched,
                )(url),
        },
      );
      return new URL(fetched.find((u) => u.includes("prop=imageinfo")) ?? "").searchParams
        .get("titles")
        ?.split("|");
    };
    const own = ["File:Früh Brauhaus Köln - Am Hof 12 und 14 (4626-28).jpg"];
    // its own picture only, not a file of the branch next door
    expect(
      await run(0.002, (claims) => {
        delete claims.P625;
      }),
    ).toEqual(own);
    // a head office's coordinates (REWE, Carrefour), 300 km away
    expect(
      await run(0.004, (claims) => {
        claims.P625 = [{ mainsnak: { datavalue: { value: { latitude: 53.6, longitude: 9.9 } } } }];
      }),
    ).toEqual(own);
    // the place's own (within ~200 m): its depicts files too
    expect(await run(0.0025, () => {})).toHaveLength(2);
  });

  it("takes address and phone only from the place's own item, not a brand's", async () => {
    const RIJKS: [number, number] = [4.8852, 52.36];
    const run = async (dLat: number, at?: [number, number]) => {
      const item = fixture("wikidata-rijksmuseum.json") as {
        entities: Record<string, { claims: Record<string, unknown> }>;
      };
      if (at)
        for (const e of Object.values(item.entities))
          e.claims.P625 = [
            { mainsnak: { datavalue: { value: { latitude: at[1], longitude: at[0] } } } },
          ];
      const media = await getMedia(
        // (a position of its own: not the cached answer of another test)
        { lat: RIJKS[1] + dLat, lon: RIJKS[0], wikidata: "Q190804", lang: "en", brief: true },
        {
          userAgent: "t",
          secret: "s",
          publicPrefix: "/p",
          fetchJson: async (url) => (url.includes("wikidata.org") ? item : {}),
        },
      );
      return media.contact?.address;
    };
    expect(await run(0.001, RIJKS)).toBe("Museumstraat 1");
    // a head office 300 km away, or an item without coordinates (a chain's)
    expect(await run(0.002, [9.9, 53.6])).toBeUndefined();
    expect(await run(0.003)).toBeUndefined();
  });

  it("uses a nearby Commons file only if its title names the place", async () => {
    const run = async (name: string) => {
      const fetched: string[] = [];
      await getMedia(
        { lat: FRUEH[1], lon: FRUEH[0], name, lang: "en" },
        {
          userAgent: "t",
          secret: "s",
          publicPrefix: "/p",
          fetchJson: answer(
            {
              "list=geosearch": "commons-geosearch.json",
              "prop=imageinfo": "commons-imageinfo.json",
              "panoramax.xyz": "panoramax-search.json",
            },
            fetched,
          ),
        },
      );
      const info = fetched.find((u) => u.includes("prop=imageinfo"));
      return {
        titles: info ? new URL(info).searchParams.get("titles") : undefined,
        searched: fetched.some((u) => u.includes("list=geosearch")),
      };
    };
    // the files around Früh show the square, a queue, a demonstration: none of Früh
    expect((await run("Früh am Dom")).titles).toBeUndefined();
    expect((await run("Wallrafplatz")).titles).toBe(
      "File:Wallrafplatz Köln, Blickrichtung Norden-1270.jpg",
    );
    // a name no title can name (a dropped pin's coordinates): not searched at all
    expect((await run("50.93700, 6.94870")).searched).toBe(false);
  });

  it("shows the pictures of an OSM panoramax tag first", async () => {
    const media = await getMedia(
      {
        lat: 52.372655,
        lon: 4.877322,
        name: "Bakkerij Wolf",
        panoramax: "67ab28c4-7150-4f7b-8a3e-c4020f33aaef",
        lang: "en",
      },
      {
        userAgent: "t",
        secret: "s",
        publicPrefix: "/p",
        fetchJson: answer({ "search?ids=": "panoramax-tagged.json" }),
      },
    );
    expect(media.photos).toHaveLength(1);
    expect(media.photos[0]).toMatchObject({ kind: "photo", via: "osm", author: "Robot8A" });
    expect(media.photos[0]?.smallUrl).toMatch(/thumb\.jpg$/);
  });

  it("falls back to nearby Commons photos when the tagged Panoramax picture is NC", async () => {
    const tagged = fixture("panoramax-tagged.json") as {
      features: [{ id: string; properties: { license: string } }];
    };
    const [picture] = tagged.features;
    picture.properties.license = "CC-BY-NC-4.0";
    const title = "File:Geisingen (Pfronstetten) Nachtaufnahme.jpg";
    const media = await getMedia(
      { lang: "en", name: "Geisingen", lat: 48.27, lon: 9.41, panoramax: picture.id },
      deps(async (url) => {
        if (url.includes("search?ids=")) return tagged;
        if (url.includes("list=geosearch")) return { query: { geosearch: [{ title }] } };
        if (url.includes("prop=imageinfo")) return fixture("commons-imageinfo-geisingen.json");
        return {};
      }),
    );
    expect(media.photos).toMatchObject([{ source: "Wikimedia Commons", via: "nearby" }]);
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
    // (and says so: not kept, asked again)
    expect(media).toEqual({ photos: [], incomplete: true });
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
    const ign = "https://panoramax.ign.fr/api/pictures/1/sd.jpg";
    const storage =
      "https://panoramax-storage-public-fast.s3.gra.perf.cloud.ovh.net/derivates/1/sd.jpg";
    const tile = storage.replace(
      "1/sd.jpg",
      "e1/40/83/d7/8149-49d9-858c-285b5514ace1/tiles/4_1.jpg",
    );
    const binary = (bytes: number[]) =>
      new Response(new Uint8Array(bytes), { headers: { "content-type": "binary/octet-stream" } });
    const answers = new Map<string, () => Response>([
      [ign, () => Response.redirect(storage)],
      [storage, () => png(12)],
      [tile, () => binary([0xff, 0xd8, 0xff, 0xe0])],
      [tile.replace("4_1.jpg", "4_2.jpg"), () => binary([1, 2, 3])],
      ["https://upload.wikimedia.org/other.png", () => Response.redirect(tile)],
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
      expect((await cache.get(ign))?.body.length).toBe(12);
      expect(await cache.get(storage)).toBeUndefined();
      expect((await cache.get(tile))?.contentType).toBe("image/jpeg");
      expect(await cache.get(tile.replace("4_1.jpg", "4_2.jpg"))).toBeUndefined();
      expect(await cache.get("https://upload.wikimedia.org/other.png")).toBeUndefined();
      expect((await cache.get("https://upload.wikimedia.org/a.png"))?.body.length).toBe(10);
      expect(await cache.get("https://upload.wikimedia.org/moved.png")).toBeUndefined();
      expect((await cache.get("https://upload.wikimedia.org/hop.png"))?.body.length).toBe(10);
      expect(await cache.get("https://upload.wikimedia.org/huge.png")).toBeUndefined();
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves a photo fetched ahead without fetching it again", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { ImageCache } = await import("../src/proxy.ts");
    const dir = mkdtempSync(join(tmpdir(), "owm-img-"));
    const real = globalThis.fetch;
    let fetches = 0;
    globalThis.fetch = (async () => {
      fetches += 1;
      return png(10);
    }) as unknown as typeof fetch;
    try {
      const cache = new ImageCache(dir, 1e9, "test");
      cache.warm("https://upload.wikimedia.org/a.png");
      // the browser asks while the download is under way
      expect((await cache.get("https://upload.wikimedia.org/a.png"))?.body.length).toBe(10);
      expect(fetches).toBe(1);
    } finally {
      globalThis.fetch = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
