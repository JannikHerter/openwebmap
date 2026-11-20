import { describe, expect, it } from "vitest";
import { NoteLimiter, noteText, validateNote } from "../src/notes.ts";
import { createApp } from "../src/server.ts";

describe("OSM notes (report a problem)", () => {
  it("validates position, region and text", () => {
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "Café closed permanently" })).toMatchObject({
      lat: 50.94,
      lon: 6.96,
    });
    expect(validateNote({ lat: 40.7, lon: -74, text: "somewhere else entirely" })).toBe(
      "outside the region",
    );
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "short" })).toBe("text too short");
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "x".repeat(1001) })).toBe("text too long");
    expect(noteText("Entrance is on the back side")).toContain("#OpenWebMap");
  });

  it("limits notes per client per hour and per day", () => {
    const limiter = new NoteLimiter(2, 3);
    const t0 = Date.parse("2026-11-20T10:00:00Z");
    expect(limiter.take("1.2.3.4", t0)).toBe(true);
    expect(limiter.take("1.2.3.4", t0 + 1)).toBe(true);
    expect(limiter.take("1.2.3.4", t0 + 2)).toBe(false);
    expect(limiter.take("5.6.7.8", t0 + 3)).toBe(true);
    // daily total reached
    expect(limiter.take("9.9.9.9", t0 + 4)).toBe(false);
    // new hour for the first client, but still the same day's total
    expect(limiter.take("1.2.3.4", t0 + 3_600_001)).toBe(false);
  });

  it("creates the note through the OSM API and returns its URL", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: String(init?.body) });
      return new Response(JSON.stringify({ type: "Feature", properties: { id: 4711 } }), {
        status: 200,
      });
    }) as typeof fetch;
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      notes: {
        limiter: new NoteLimiter(),
        osmApi: "https://api.openstreetmap.org",
        fetch: fakeFetch,
      },
    });
    const res = await app.request("/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "1.2.3.4" },
      body: JSON.stringify({ lat: 50.94, lon: 6.96, text: "The café moved to Domkloster 4" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 4711, url: "https://www.openstreetmap.org/note/4711" });
    expect(calls[0]?.url).toBe("https://api.openstreetmap.org/api/0.6/notes.json");
    expect(calls[0]?.body).toContain("text=The+caf%C3%A9+moved");
  });
});
