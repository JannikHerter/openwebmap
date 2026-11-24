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
