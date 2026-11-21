import type { StreetPicture } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server.ts";
import { nearestPicture, type PanoramaxItem, parseStreetItem } from "../src/street.ts";

const ID = "e14083d7-8149-49d9-858c-285b5514ace1";
const COLLECTION = "1cfc5bf7-f500-4b6b-8e33-ef41c71485c0";
const PREV = "2e2c2776-90ea-4bf1-ab13-c3204b6a28e7";
const NEXT = "72204998-d19e-4e89-97bd-367d64454cde";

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
  links: [{ rel: "prev", id: PREV }, { rel: "next", id: NEXT }, { rel: "collection" }],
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
      prev: { collection: COLLECTION, id: PREV },
      next: { collection: COLLECTION, id: NEXT },
    });
    expect(p?.url.startsWith("/proxy?src=")).toBe(true);
  });

  it("rejects images from hosts the proxy doesn't allow", () => {
    const evil = { ...item, assets: { sd: { href: "https://evil.example/x.jpg" } } };
    expect(parseStreetItem(evil, proxied)).toBeUndefined();
  });

  it("ignores malformed neighbour ids", () => {
    const p = parseStreetItem({ ...item, links: [{ rel: "next", id: "../../admin" }] }, proxied);
    expect(p?.next).toBeUndefined();
  });
});

describe("nearestPicture", () => {
  const now = Date.parse("2026-11-21T00:00:00Z");
  const at = (lon: number, takenAt: string) =>
    ({ lngLat: [lon, 50.94], takenAt }) as unknown as StreetPicture;

  it("prefers a recent picture when the distance is similar", () => {
    const old = at(6.9581, "2012-01-01T00:00:00Z");
    const recent = at(6.9583, "2026-01-01T00:00:00Z");
    expect(nearestPicture([old, recent], [6.958, 50.94], now)).toBe(recent);
  });

  it("ignores pictures beyond the search radius", () => {
    expect(nearestPicture([at(6.97, "2026-01-01T00:00:00Z")], [6.958, 50.94], now)).toBeUndefined();
  });
});

describe("GET /v1/street", () => {
  const urls: string[] = [];
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {} as never,
    fetchJson: async (url) => {
      urls.push(url);
      if (url.includes("/search?")) return { features: [item] };
      return item;
    },
  });

  it("returns the nearest picture with a signed image url", async () => {
    const res = await app.request("/v1/street?lat=50.9419&lon=6.9572");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { picture: StreetPicture };
    expect(body.picture.id).toBe(ID);
    expect(body.picture.url).toMatch(/^\/api\/places\/v1\/image\/[\w-]+\?src=/);
  });

  it("loads a neighbour by id", async () => {
    const res = await app.request(`/v1/street/${COLLECTION}/${ID}`);
    expect(res.status).toBe(200);
    expect(urls.some((u) => u.endsWith(`/collections/${COLLECTION}/items/${ID}`))).toBe(true);
  });

  it("rejects bad input without calling upstream", async () => {
    const before = urls.length;
    expect((await app.request("/v1/street?lat=999&lon=6")).status).toBe(400);
    expect((await app.request(`/v1/street/${COLLECTION}/not-a-uuid`)).status).toBe(400);
    expect(urls.length).toBe(before);
  });
});
