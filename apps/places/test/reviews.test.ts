import { describe, expect, it } from "vitest";
import { geoSubject, selectReviews } from "../src/reviews.ts";
import { createApp } from "../src/server.ts";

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

  it("cleans texts and clamps ratings", () => {
    const r = selectReviews(
      {
        reviews: [
          review("geo:50.9413,6.9583", {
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
    expect(r.reviews[0]?.nickname).toHaveLength(40);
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

describe("POST /v1/reviews", () => {
  /** A review signed like the app does (ES256 over header.payload, key in the header). */
  async function signed(payload: Record<string, unknown>) {
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const header = {
      alg: "ES256",
      typ: "JWT",
      kid: `-----BEGIN PUBLIC KEY-----${spki}-----END PUBLIC KEY-----`,
      jwk: JSON.stringify(jwk),
    };
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const data = `${enc(header)}.${enc(payload)}`;
    const sig = sign("sha256", Buffer.from(data), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return `${data}.${sig.toString("base64url")}`;
  }

  it("checks a signed review and passes it on to Mangrove", async () => {
    const { NoteLimiter } = await import("../src/notes.ts");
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
    const jwt = await signed({
      sub: "geo:50.941300,6.958300?q=Fr%C3%BCh%20am%20Dom&u=30",
      rating: 75,
      iat: Math.floor(Date.now() / 1000),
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
