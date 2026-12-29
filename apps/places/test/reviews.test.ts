import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import type { ReviewOriginal, ReviewsResponse } from "@openwebmap/shared";
import { BUILT_IN_REGION } from "@openwebmap/shared/served-region";
import { describe, expect, it } from "vitest";
import { NoteLimiter } from "../src/notes.ts";
import { regionWithMargin, setRegion } from "../src/region.ts";
import {
  geoSubject,
  ReviewMirror as Mirror,
  selectReviews,
  validateReviewJwt,
} from "../src/reviews.ts";
import { createApp } from "../src/server.ts";
import { standInMangrove } from "./mangrove-stand-in.ts";

const review = (sub: string, extra: Record<string, unknown> = {}) => ({
  payload: { sub, rating: 80, opinion: "Good", iat: 1_795_533_971, ...extra },
});

const place = { name: "Früh am Dom", lat: 50.9413, lon: 6.9583 };

describe("geoSubject", () => {
  it("reads the position of a geo: subject", () => {
    expect(geoSubject("geo:50.9413,6.9583?q=Fr%C3%BCh&u=30")).toEqual({
      lat: 50.9413,
      lon: 6.9583,
    });
    expect(geoSubject("https://example.org")).toBeUndefined();
  });
});

describe("selectReviews", () => {
  it("credits each review, including imports and excerpts, even in a mixed list", () => {
    const sub = "geo:50.9413,6.9583?q=Fr%C3%BCh";
    const r = selectReviews(
      {
        reviews: [
          review(sub),
          {
            signature: "import-1",
            ...review(sub, {
              opinion: "A".repeat(835),
              metadata: { license: "CC-BY-SA-4.0", nickname: "Bo" },
            }),
          },
          review(sub, { metadata: { license: "CC-BY-SA-3.0" } }),
          review(sub, { metadata: { license: "CC-BY-4.0" } }),
          review(sub, { metadata: { license: "unknown" } }),
        ],
      },
      place,
    );
    expect(r.count).toBe(4);
    expect(r.license).toBe("CC BY 4.0, CC BY-SA 4.0, CC BY-SA 3.0");
    expect(r.reviews.map((x) => x.license)).toEqual([
      "CC BY 4.0",
      "CC BY-SA 4.0",
      "CC BY-SA 3.0",
      "CC BY 4.0",
    ]);
    expect(r.reviews[0]?.modified).toBeUndefined();
    expect(r.reviews[1]).toMatchObject({
      nickname: "Bo",
      opinion: "A".repeat(600),
      modified: true,
      url: "https://mangrove.reviews/list?signature=import-1",
    });
  });

  it("keeps reviews at the place or of its OSM object", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9414,6.9584?q=Fr%C3%BCh&u=30"),
          review("geo:48.1,11.5?q=Fr%C3%BCh&u=30"), // same name in Munich
          review("geo:50.95,6.97?q=x", { metadata: { osm_id: "node/1" } }),
        ],
      },
      { ...place, osm: "node/1" },
    );
    expect(r.count).toBe(2);
    expect(r.average).toBe(80);
  });

  it("leaves out reviews of something else at the same spot", () => {
    const at = "geo:50.894921,4.341377";
    const r = selectReviews(
      {
        reviews: [
          review(`${at}?q=Atomium&u=30`),
          review(`${at}?q=Atomium%20Restaurant&u=30`, { opinion: "The restaurant" }),
        ],
      },
      { name: "Atomium", lat: 50.894921, lon: 4.341377 },
    );
    expect(r.reviews.map((x) => x.opinion)).toEqual(["Good"]);
    // a shorter form of the place's own name is still this place
    const short = selectReviews(
      { reviews: [review("geo:50.9414,6.9584?q=Fr%C3%BCh%20am%20Dom&u=30")] },
      { name: "Brauhaus Früh am Dom", lat: 50.9413, lon: 6.9583 },
    );
    expect(short.count).toBe(1);
  });

  it("recognises the version in a Mangrove OSM reference, keeping the type and whole id", () => {
    const museum = {
      name: "Hamburger Bahnhof - Museum for Contemporary Art",
      lat: 52.52844,
      lon: 13.372039,
      osm: "node/1860480265",
    };
    const at = (osm_id: string, license?: string) =>
      review(
        "geo:52.52844,13.372039?q=Hamburger%20Bahnhof%20-%20Nationalgalerie%20der%20Gegenwart",
        { metadata: { osm_id, license } },
      );
    const reviews = [
      at("node/1860480265/14"),
      at("node/1860480265/14", "CC-BY-4.0"),
      at("way/1860480265/14"),
      at("node/18604802650/14"),
      at("node/1860480265/14/1"),
    ];
    expect(selectReviews({ reviews }, museum).count).toBe(2);
    const imported = at("node/1860480265/14", "CC-BY-SA-4.0");
    expect(selectReviews({ reviews: [imported] }, museum).reviews[0]?.license).toBe("CC BY-SA 4.0");
  });

  it("cleans texts and clamps ratings", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", {
            rating: 140,
            opinion: "  <b>very</b>\n good ",
            metadata: { nickname: "A".repeat(100) },
          }),
        ],
      },
      place,
    );
    expect(r.reviews[0]?.rating).toBe(100);
    // shown as text by the app, never as HTML
    expect(r.reviews[0]?.opinion).toBe("<b>very</b> good");
    expect(r.reviews[0]?.modified).toBe(true);
    expect(r.reviews[0]?.nickname).toHaveLength(40);
  });

  it("leaves out a review without a name, unless it names the OSM object", () => {
    // by position alone it would be every place within 150 m (Mangrove has some in Ghent, Liège)
    const nameless = review("geo:50.9413,6.9583?u=10");
    expect(selectReviews({ reviews: [nameless] }, place).count).toBe(0);
    const withOsm = review("geo:50.9413,6.9583?u=10", { metadata: { osm_id: "node/1" } });
    expect(selectReviews({ reviews: [withOsm] }, { ...place, osm: "node/1" }).count).toBe(1);
  });

  it("has no average without ratings", () => {
    expect(selectReviews({ reviews: [] }, place).average).toBeUndefined();
  });
});

describe("GET /v1/reviews", () => {
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    fetchJson: async () => ({ reviews: [review("geo:50.9413,6.9583?q=x")] }),
  });

  it("needs a name and a position", async () => {
    expect((await app.request("/v1/reviews?lat=50&lon=7")).status).toBe(400);
    expect((await app.request("/v1/reviews?name=x&lat=99&lon=7")).status).toBe(400);
  });

  it("answers with the place's reviews", async () => {
    const res = await app.request("/v1/reviews?name=x&lat=50.9413&lon=6.9583");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { count: number }).count).toBe(1);
  });
});

describe("Reviews with a translated name", () => {
  it("also searches the OSM name and merges the results", async () => {
    const urls: string[] = [];
    const { Reviews } = await import("../src/reviews.ts");
    const reviews = new Reviews("test", async (url) => {
      urls.push(url);
      return url.includes("K%C3%B6lner")
        ? { reviews: [review("geo:50.9413,6.9583?q=K%C3%B6lner%20Dom")] }
        : { reviews: [] };
    });
    const r = await reviews.forPlace({
      name: "Cologne Cathedral",
      altName: "Kölner Dom",
      lat: 50.9413,
      lon: 6.9583,
    });
    expect(urls).toHaveLength(2);
    expect(r.count).toBe(1);
  });
});

/** Signs like the app does (ES256 over header.payload, key in the header), with a key of its own. */
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const header = {
    alg: "ES256",
    typ: "JWT",
    kid: `-----BEGIN PUBLIC KEY-----${spki}-----END PUBLIC KEY-----`,
    jwk: JSON.stringify(publicKey.export({ format: "jwk" })),
  };
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return (payload: Record<string, unknown>) => {
    const data = `${enc(header)}.${enc({ iat: Math.floor(Date.now() / 1000), ...payload })}`;
    const sig = signBytes("sha256", Buffer.from(data), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${data}.${sig.toString("base64url")}`;
  };
}

describe("photos in reviews", () => {
  const sub = "geo:50.9413,6.9583?q=Fr%C3%BCh";
  const stored = (c: string) => `https://files.mangrove.reviews/${c.repeat(43)}`;
  const photosOf = (images: unknown, extra: Record<string, unknown> = {}) =>
    selectReviews({ reviews: [review(sub, { images, ...extra })] }, place, (src) => `/p?${src}`)
      .reviews[0]?.photos;

  it("go through the proxy, with their label", () => {
    expect(
      photosOf([
        { src: stored("a"), label: null },
        { src: stored("b"), label: " The  courtyard " },
      ]),
    ).toEqual([{ url: `/p?${stored("a")}` }, { url: `/p?${stored("b")}`, label: "The courtyard" }]);
  });

  it("are only those of Mangrove's own store, at most five", () => {
    expect(
      photosOf([
        { src: "https://example.org/a.jpg" },
        { src: `https://files.mangrove.reviews/${"a".repeat(43)}?x=1` },
        { src: `http://files.mangrove.reviews/${"a".repeat(43)}` },
        { src: 7 },
        null,
      ]),
    ).toBeUndefined();
    expect(photosOf("https://files.mangrove.reviews")).toBeUndefined();
    expect(photosOf([..."abcdefg"].map((c) => ({ src: stored(c) })))).toHaveLength(5);
  });

  it("are enough for a review without stars or words", () => {
    expect(
      photosOf([{ src: stored("a") }], { rating: undefined, opinion: undefined }),
    ).toHaveLength(1);
  });
});

describe("editing and deleting a review", () => {
  const dom = { name: "Kölner Dom", lat: "50.9413", lon: "6.9583" };
  const sub = "geo:50.941300,6.958300?q=K%C3%B6lner%20Dom&u=30";
  const photo = `https://files.mangrove.reviews/${"a".repeat(43)}`;
  const idOf = (jwt: string) => jwt.split(".")[2] ?? "";

  async function service({ mirrored }: { mirrored: boolean }) {
    const mangrove = standInMangrove();
    const forgotten: string[] = [];
    const mirror = mirrored ? new Mirror("test", mangrove.get) : undefined;
    await mirror?.refresh();
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: { forget: async (src: string) => void forgotten.push(src) } as never,
      fetchJson: mangrove.get,
      reviewWrites: { limiter: new NoteLimiter(100, 100), fetch: mangrove.submit },
      ...(mirror ? { reviewMirror: mirror } : {}),
    });
    const post = async (jwt: string) =>
      (
        await app.request("/v1/reviews", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jwt }),
        })
      ).status;
    const card = async () =>
      (await (
        await app.request(`/v1/reviews?${new URLSearchParams(dom)}`)
      ).json()) as ReviewsResponse;
    return { app, mangrove, mirror, forgotten, post, card };
  }

  for (const mirrored of [true, false])
    it(`shows at once what its author changed (${mirrored ? "copy of the region" : "search by name"})`, async () => {
      const { app, post, card } = await service({ mirrored });
      const mine = signer();
      const written = mine({ sub, rating: 25, opinion: "Two\nlines", metadata: { nickname: "A" } });
      expect(await post(written)).toBe(200);
      const id = idOf(written);
      const [shown] = (await card()).reviews;
      expect(shown).toMatchObject({ id, rating: 25, opinion: "Two lines" });
      const { kid } = JSON.parse(Buffer.from(written.split(".")[0] ?? "", "base64url").toString());
      expect(shown?.kid).toBe(kid);

      // the author's device starts from the review as it was signed
      const res = await app.request(`/v1/reviews/original/${id}`);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const original = (await res.json()) as ReviewOriginal;
      expect(original).toMatchObject({ opinion: "Two\nlines", metadata: { nickname: "A" } });

      const edit = { sub: `urn:maresi:${id}`, action: "edit" };
      // the newest edit counts: their times are set here, not by how long the test takes
      const better = { rating: 100, opinion: "Better", iat: original.iat + 1 };
      expect(await post(mine({ ...edit, ...better }))).toBe(200);
      let after = await card();
      // the id stays that of the first version: a second edit names it too
      expect(after).toMatchObject({ count: 1, average: 100, reviews: [{ id, opinion: "Better" }] });
      const fair = { rating: 50, opinion: "Fair", iat: original.iat + 2 };
      expect(await post(mine({ ...edit, ...fair }))).toBe(200);
      after = await card();
      expect(after).toMatchObject({ count: 1, average: 50, reviews: [{ id, opinion: "Fair" }] });
      expect(await (await app.request(`/v1/reviews/original/${id}`)).json()).toMatchObject({
        opinion: "Fair",
      });

      expect(await post(mine({ sub: edit.sub, action: "delete" }))).toBe(200);
      expect(await card()).toMatchObject({ count: 0, reviews: [] });
      expect((await app.request(`/v1/reviews/original/${id}`)).status).toBe(404);
      // deleted before, with another app: that is what was asked for
      expect(await post(mine({ sub: edit.sub, action: "delete" }))).toBe(200);
      expect(await post(mine({ ...edit, rating: 0 }))).toBe(502);
    });

  it("is up to Mangrove's check of the key: another's review stays as it is", async () => {
    const { post, card } = await service({ mirrored: true });
    const written = signer()({ sub, rating: 100 });
    await post(written);
    const other = signer();
    const about = `urn:maresi:${idOf(written)}`;
    expect(await post(other({ sub: about, action: "edit", rating: 0 }))).toBe(502);
    expect(await post(other({ sub: about, action: "delete" }))).toBe(502);
    expect(await card()).toMatchObject({ count: 1, average: 100 });
  });

  it("a reload that asked before an edit or a deletion doesn't undo it, and a deleted review's photos go", async () => {
    const mine = signer();
    const written = mine({ sub, rating: 100, images: [{ src: photo }] });
    const row = {
      signature: idOf(written),
      kid: JSON.parse(Buffer.from(written.split(".")[0] ?? "", "base64url").toString()).kid,
      payload: JSON.parse(Buffer.from(written.split(".")[1] ?? "", "base64url").toString()),
    };
    const { post, card, mangrove, mirror, forgotten } = await service({ mirrored: true });
    mangrove.reviews.push(row);
    await mirror?.refresh();
    expect((await card()).reviews[0]?.photos).toHaveLength(1);
    const about = `urn:maresi:${row.signature}`;
    const edit = { rating: 50, images: [{ src: photo }], iat: row.payload.iat + 1 };
    expect(await post(mine({ sub: about, action: "edit", ...edit }))).toBe(200);
    mangrove.reviews.pop();
    await mirror?.refresh();
    expect(await card()).toMatchObject({ count: 1, average: 50 });
    expect(await post(mine({ sub: about, action: "delete" }))).toBe(200);
    expect(forgotten).toEqual([photo]);
    mangrove.reviews.push(row);
    await mirror?.refresh();
    expect((await card()).count).toBe(0);
  });

  it("passes on only what an edit or a deletion may say", () => {
    const mine = signer();
    const about = `urn:maresi:${"a".repeat(86)}`;
    const check = (payload: Record<string, unknown>) => {
      const r = validateReviewJwt(mine(payload));
      return typeof r === "string" ? r : r.action;
    };
    const edit = { sub: about, action: "edit", rating: 50 };
    expect(check(edit)).toBe("edit");
    // everything the review had, also what another app wrote
    expect(
      check({
        ...edit,
        opinion: "ü".repeat(1000),
        images: [{ src: photo, label: "The nave" }, { src: "https://example.org/a.jpg" }],
        metadata: { age: 40, original_url: `https://example.org/${"a".repeat(400)}` },
      }),
    ).toBe("edit");
    expect(check({ ...edit, rating: undefined })).toBe("rating or opinion required");
    expect(check({ ...edit, sub })).toBe("review subject required");
    expect(check({ ...edit, sub: "urn:maresi:abc" })).toBe("review subject required");
    expect(check({ ...edit, images: [{ src: "javascript:alert(1)" }] })).toBe("bad images");
    expect(check({ sub: about, action: "delete" })).toBe("delete");
    expect(check({ sub: about, action: "delete", opinion: "x" })).toMatch(/no rating/);
    for (const action of ["report_abuse", "comment", null])
      expect(check({ ...edit, action })).toBe("reviews only");
    // new reviews bring no photos (yet), and are about a place
    expect(check({ sub, rating: 50, images: [{ src: photo }] })).toBe("reviews only");
    expect(check({ sub: about, rating: 50 })).toBe("geo subject required");
  });
});

describe("POST /v1/reviews", () => {
  it("checks a signed review and passes it on to Mangrove", async () => {
    const calls: Array<{ url: string; body: unknown; method?: string }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body, method: init?.method });
      return new Response("true", { status: 200 });
    }) as typeof fetch;
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      reviewWrites: { limiter: new NoteLimiter(1, 10), fetch: fakeFetch },
    });
    const jwt = signer()({
      sub: "geo:50.941300,6.958300?q=Fr%C3%BCh%20am%20Dom&u=30",
      rating: 75,
      metadata: { client_id: "https://openwebmap.example" },
    });
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      app.request("/v1/reviews", {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-ip": "1.2.3.4", ...headers },
        body: JSON.stringify(body),
      });

    // another site can't make its visitors post reviews
    expect((await post({ jwt }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ jwt: "a.b.c" })).status).toBe(400);
    const res = await post({ jwt });
    expect(res.status).toBe(200);
    expect(calls).toEqual([
      { url: "https://api.mangrove.reviews/submit", body: jwt, method: "POST" },
    ]);
    // one per hour for this client in the test limiter
    expect((await post({ jwt })).status).toBe(429);
  });
});

describe("review matching by name", () => {
  it("leaves out a nearby review of a place with another name", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9413,6.9583?q=Brauhaus%20Fr%C3%BCh%20am%20Dom&u=30"),
          review("geo:50.9414,6.9584?q=Caf%C3%A9%20Reichard&u=30"),
        ],
      },
      place,
    );
    expect(r.count).toBe(1);
  });
});

describe("reviews that don't count", () => {
  it("leaves out reviews a program wrote", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", {
            rating: 88,
            metadata: { is_generated: true, nickname: "Review Summarizer" },
          }),
          review("geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", { rating: 50 }),
        ],
      },
      place,
    );
    expect(r.count).toBe(1);
    expect(r.average).toBe(50);
  });

  it("shows a review by someone who works there but leaves it out of the average", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", {
            rating: 100,
            iat: 2,
            metadata: { is_affiliated: true },
          }),
          review("geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", { rating: 50, iat: 1 }),
        ],
      },
      place,
    );
    expect(r.count).toBe(2);
    expect(r.average).toBe(50);
  });

  it("leaves out claims, reports and deletions, and places an edit by the reviewed subject", () => {
    const r = selectReviews(
      {
        reviews: [
          review("urn:maresi:abc", { action: "report_abuse" }),
          review("https://example.org", { action: "equivalence" }),
          {
            original_sub: "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom",
            ...review("urn:maresi:abc", { action: "edit", rating: 25 }),
          },
        ],
      },
      place,
    );
    expect(r.count).toBe(1);
    expect(r.average).toBe(25);
  });

  it("leaves out reviews of reviews (they rate the review, not the place)", () => {
    const r = selectReviews(
      {
        reviews: [
          {
            original_sub: "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom",
            ...review("urn:maresi:abc", { rating: 0 }),
          },
        ],
      },
      place,
    );
    expect(r.count).toBe(0);
  });
});

describe("a place named with its town", () => {
  // Mangrove's Rijksmuseum review is filed as "Rijksmuseum Amsterdam"
  const rijks = { name: "Rijksmuseum", lat: 52.36, lon: 4.8852, city: "Amsterdam" };
  const at = (q: string) => review(`geo:52.3599976,4.8852188?q=${encodeURIComponent(q)}&u=30`);

  it("matches the name with the town after or before it", () => {
    expect(selectReviews({ reviews: [at("Rijksmuseum Amsterdam")] }, rijks).count).toBe(1);
    expect(selectReviews({ reviews: [at("Amsterdam Rijksmuseum")] }, rijks).count).toBe(1);
  });

  it("not another word, and not without knowing the town", () => {
    expect(selectReviews({ reviews: [at("Rijksmuseum Shop")] }, rijks).count).toBe(0);
    const { city: _c, ...noCity } = rijks;
    expect(selectReviews({ reviews: [at("Rijksmuseum Amsterdam")] }, noCity).count).toBe(0);
  });
});

describe("ReviewMirror", () => {
  const signed = (signature: string, sub: string, extra: Record<string, unknown> = {}) => ({
    signature,
    payload: { sub, rating: 75, iat: 100, ...extra },
  });

  it("finds Berlin Zoo by its tagged article on cards and lists without picking up neighbours", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const zoo = {
      name: "Berlin Zoo",
      lat: "52.508449",
      lon: "13.339231",
      osm: "way/9393789",
      wikipedia: "de:Zoologischer Garten Berlin",
    };
    const at = "geo:52.5078303,13.3394157?q=Zoologischer%20Garten";
    const title = `${at}%20Berlin`;
    const mirror = new ReviewMirror("test", async () => ({
      reviews: [
        signed("zoo", title, { rating: 100 }),
        signed("station", at),
        signed("shop", `${title}%20Shop`),
        signed("other", title, { metadata: { osm_id: "node/1/2" } }),
        signed("far", "geo:52.512,13.339?q=Zoologischer%20Garten%20Berlin"),
        signed("bot", title, { metadata: { is_generated: true } }),
        signed("unknown licence", title, { metadata: { license: "unknown" } }),
      ],
    }));
    await mirror.refresh();
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      reviewMirror: mirror,
    });
    const card = await app.request(`/v1/reviews?${new URLSearchParams(zoo)}`);
    expect(await card.json()).toMatchObject({ count: 1, average: 100 });
    const list = await app.request("/v1/reviews/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ places: [zoo, { ...zoo, wikipedia: undefined }] }),
    });
    expect(await list.json()).toEqual({ summaries: [{ count: 1, average: 100 }, null] });
  });

  it("doesn't cover what came to the region since, also inside the box around its islands", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const region = { ...BUILT_IN_REGION, islands: [[-30, 30, -29, 31]] as const };
    setRegion(region);
    try {
      const mirror = new ReviewMirror("test", async () => ({ reviews: [] }));
      await mirror.refresh();
      expect(mirror.covers(30.5, -29.5)).toBe(true);
      setRegion({ ...region, islands: [...region.islands, [-28, 32, -27, 33]] });
      expect(mirror.covers(32.5, -27.5)).toBe(false);
      await mirror.refresh();
      expect(mirror.covers(32.5, -27.5)).toBe(true);
    } finally {
      setRegion(BUILT_IN_REGION);
    }
  });

  it("loads the region page by page, then only what is new", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const urls: string[] = [];
    const page = Array.from({ length: 1000 }, (_, i) =>
      signed(`s${i}`, `geo:50.94${String(i).padStart(3, "0")},6.95?q=P${i}`),
    );
    let next: unknown[] = [];
    const mirror = new ReviewMirror("test", async (url) => {
      urls.push(url);
      if (url.includes("gt_iat=")) return { reviews: next };
      return {
        reviews: url.includes("offset=0")
          ? page
          : [signed("last", "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom")],
      };
    });
    expect(mirror.covers(50.94, 6.95)).toBe(false);
    await mirror.refresh();
    expect(urls.map((u) => new URL(u).searchParams.get("offset"))).toEqual(["0", "1000"]);
    const { west, south, east, north } = regionWithMargin(0.2);
    expect(new URL(urls[0] ?? "").searchParams.get("bbox")).toBe(
      [west, south, east, north].join(","),
    );
    expect(mirror.size).toBe(1001);
    expect(mirror.covers(50.94, 6.95)).toBe(true);
    expect(mirror.covers(48.21, 16.37)).toBe(true); // Wien
    expect(mirror.covers(48.14, 11.58)).toBe(true); // München
    const outsideLat = south - 0.01;
    expect(mirror.covers(outsideLat, 9.19)).toBe(false);

    next = [
      signed("new", "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", { iat: 200 }),
      // an edit replaces the review it names
      {
        ...signed("edit", "urn:maresi:last", { iat: 300, rating: 0, action: "edit" }),
        original_sub: "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom",
      },
      // somewhere else: not kept
      signed("outside", `geo:${outsideLat},9.19?q=Caf%C3%A9`),
    ];
    expect(await mirror.update()).toBe(2);
    expect(urls.at(-1)).toContain("gt_iat=100");
    const r = selectReviews({ reviews: mirror.near(place.lat, place.lon) }, place);
    expect(r.count).toBe(2);
    expect(r.average).toBe(37.5);
    await mirror.update();
    expect(urls.at(-1)).toContain("gt_iat=300");
  });

  it("keeps the latest edit only, and no reviews of reviews", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const dom = "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom";
    let next: unknown[] = [];
    const mirror = new ReviewMirror("test", async (url) =>
      url.includes("gt_iat=")
        ? { reviews: next }
        : {
            // the latest version of an edited review (Mangrove lists no other), and a review of it
            reviews: [
              {
                ...signed("edit1", "urn:maresi:orig", { iat: 300, rating: 0, action: "edit" }),
                original_sub: dom,
              },
              {
                ...signed("meta", "urn:maresi:orig", { iat: 200, rating: 100 }),
                original_sub: dom,
              },
            ],
          },
    );
    await mirror.refresh();
    const count = () => selectReviews({ reviews: mirror.near(place.lat, place.lon) }, place);
    expect(count()).toMatchObject({ count: 1, average: 0 });
    // edited again: the new edit names the original as well, and replaces the first edit
    next = [
      {
        ...signed("edit2", "urn:maresi:orig", { iat: 400, rating: 50, action: "edit" }),
        original_sub: dom,
      },
    ];
    await mirror.update();
    expect(count()).toMatchObject({ count: 1, average: 50 });
  });

  it("loads everything again when the new ones fill a page", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const urls: string[] = [];
    const many = Array.from({ length: 1000 }, (_, i) =>
      signed(`n${i}`, `geo:50.9413,6.9583?q=P${i}`, { iat: 500 }),
    );
    let loaded = false;
    const mirror = new ReviewMirror("test", async (url) => {
      urls.push(url);
      if (url.includes("gt_iat=")) return { reviews: many };
      if (!loaded) return { reviews: [] };
      return { reviews: url.includes("offset=0") ? many : [signed("old", "geo:50.9,6.9?q=Old")] };
    });
    await mirror.refresh();
    loaded = true;
    expect(await mirror.update()).toBe(1001);
    expect(urls.at(-1)).toContain("offset=1000");
  });

  it("answers place cards and lists without asking Mangrove", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const mirror = new ReviewMirror("test", async () => ({
      reviews: [signed("a", "geo:50.9413,6.9583?q=Fr%C3%BCh%20am%20Dom", { rating: 100 })],
    }));
    await mirror.refresh();
    let searches = 0;
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      fetchJson: async () => {
        searches++;
        return { reviews: [] };
      },
      reviewMirror: mirror,
    });
    const card = await app.request("/v1/reviews?name=Fr%C3%BCh%20am%20Dom&lat=50.9413&lon=6.9583");
    expect(((await card.json()) as { count: number }).count).toBe(1);
    const list = await app.request("/v1/reviews/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        places: [
          { name: "Früh am Dom", lat: 50.9413, lon: 6.9583, osm: "node/1" },
          { name: "Café Reichard", lat: 50.9414, lon: 6.9584 },
          { name: "", lat: 1, lon: 2 },
        ],
      }),
    });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ summaries: [{ count: 1, average: 100 }, null, null] });
    expect(searches).toBe(0);
    const tooMany = await app.request("/v1/reviews/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ places: Array.from({ length: 51 }, () => ({})) }),
    });
    expect(tooMany.status).toBe(400);
  });

  it("gives lists no answer while the copy isn't loaded (not one they'd keep as none)", async () => {
    const { ReviewMirror } = await import("../src/reviews.ts");
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      reviewMirror: new ReviewMirror("test", async () => ({ reviews: [] })),
    });
    const list = await app.request("/v1/reviews/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ places: [{ name: "Früh am Dom", lat: 50.9413, lon: 6.9583 }] }),
    });
    expect(list.status).toBe(503);
  });
});
