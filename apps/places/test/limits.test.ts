import { RateLimiter } from "@openwebmap/shared/limits";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/server.ts";

describe("RateLimiter", () => {
  it("allows a burst, then refills over time, per client", () => {
    const limiter = new RateLimiter(3, 1);
    const t0 = 1_000_000;
    expect([1, 2, 3, 4].map(() => limiter.take("a", t0))).toEqual([true, true, true, false]);
    expect(limiter.take("b", t0)).toBe(true);
    expect(limiter.take("a", t0 + 999)).toBe(false);
    expect(limiter.take("a", t0 + 2000)).toBe(true);
  });

  it("forgets a client once its bucket is full again (the privacy page says so)", () => {
    const limiter = new RateLimiter(3, 1);
    const t0 = 1_000_000;
    limiter.take("a", t0);
    limiter.sweep(t0 + 2999);
    expect(limiter.size).toBe(1);
    limiter.sweep(t0 + 3000);
    expect(limiter.size).toBe(0);
  });
});

describe("NoteLimiter", () => {
  it("forgets a client an hour after its last note", async () => {
    const { NoteLimiter } = await import("../src/notes.ts");
    const limiter = new NoteLimiter();
    const t0 = Date.parse("2026-12-05T10:00:00Z");
    limiter.take("a", t0);
    limiter.take("a", t0 + 600_000);
    limiter.sweep(t0 + 3_600_000);
    expect(limiter.size).toBe(1);
    limiter.sweep(t0 + 4_200_000);
    expect(limiter.size).toBe(0);
  });
});

describe("limits on lookups", () => {
  it("answers 429 once a client has used its share", async () => {
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      limits: {
        lookups: new RateLimiter(2, 0.001),
        tiles: new RateLimiter(2, 0.001),
        charging: new RateLimiter(2, 0.001),
      },
    } as never);
    const get = (ip: string) =>
      app.request("/v1/reviews?name=x&lat=50&lon=6", { headers: { "x-client-ip": ip } });
    await get("203.0.113.5");
    await get("203.0.113.5");
    const third = await get("203.0.113.5");
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("10");
    expect((await get("203.0.113.6")).status).not.toBe(429);
  });

  it("plans charging stops for a client whose place cards used up the lookups", async () => {
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      limits: {
        lookups: new RateLimiter(1, 0.001),
        tiles: new RateLimiter(1, 0.001),
        charging: new RateLimiter(2, 0.001),
      },
    } as never);
    const headers = { "x-client-ip": "203.0.113.5" };
    await app.request("/v1/reviews?name=x&lat=50&lon=6", { headers });
    expect((await app.request("/v1/reviews?name=x&lat=50&lon=6", { headers })).status).toBe(429);
    // Köln → Leverkusen
    const line = encodeURIComponent(
      encodePolyline(
        [
          [6.96, 50.94],
          [7.0, 51.03],
        ],
        5,
      ),
    );
    const along = () => app.request(`/v1/charging/along?line=${line}`, { headers });
    expect((await along()).status).toBe(200);
    expect((await along()).status).toBe(200);
    // with a limit of its own
    expect((await along()).status).toBe(429);
  });

  it("can't be dodged with a made-up X-Forwarded-For", async () => {
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
      limits: {
        lookups: new RateLimiter(1, 0.001),
        tiles: new RateLimiter(1, 0.001),
        charging: new RateLimiter(1, 0.001),
      },
    } as never);
    const get = (spoofed: string) =>
      app.request("/v1/reviews?name=x&lat=50&lon=6", {
        headers: { "x-client-ip": "203.0.113.5", "x-forwarded-for": spoofed },
      });
    await get("198.51.100.77");
    expect((await get("198.51.100.78")).status).toBe(429);
  });
});

describe("request bodies", () => {
  it("refuses a huge body before reading it", async () => {
    const app = createApp({
      userAgent: "test",
      fetchJson: async () => ({}),
      images: {} as never,
    } as never);
    const res = await app.request("/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(100_000) }),
    });
    expect(res.status).toBe(413);
  });
});

describe("writes from other sites", () => {
  const app = createApp({
    userAgent: "test",
    fetchJson: async () => ({}),
    images: {} as never,
  } as never);
  it("refuses cross-site requests and non-JSON bodies", async () => {
    const cross = await app.request("/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: "{}",
    });
    expect(cross.status).toBe(403);
    const plain = await app.request("/v1/live", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: '{"minutes":15}',
    });
    expect(plain.status).toBe(415);
  });
});
