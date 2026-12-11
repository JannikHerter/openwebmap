import { describe, expect, it } from "vitest";
import { NoteLimiter, noteLinks, noteText, validateNote } from "../src/notes.ts";
import { createApp } from "../src/server.ts";

describe("OSM notes (report a problem)", () => {
  it("validates position, region and text", () => {
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "Café closed permanently" })).toMatchObject({
      lat: 50.94,
      lon: 6.96,
    });
    // München and Wien (south of the old box's edge at 49.2° N)
    for (const [lat, lon] of [
      [48.14, 11.58],
      [48.21, 16.37],
    ] as const)
      expect(validateNote({ lat, lon, text: "Café closed permanently" })).toMatchObject({ lat });
    expect(validateNote({ lat: 40.7, lon: -74, text: "somewhere else entirely" })).toBe(
      "outside the region",
    );
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "short" })).toBe("text too short");
    expect(validateNote({ lat: 50.94, lon: 6.96, text: "x".repeat(1001) })).toBe("text too long");
    expect(noteText("Entrance is on the back side")).toContain("#OpenWebMap");
  });

  it("counts web links, but not to the OSM object, and refuses a list of them", () => {
    const menu =
      "Curry 36: Link zur Speisekarte: https://curry36.de/speisekarte\n" +
      "(website:menu=* https://www.openstreetmap.org/node/30022140)";
    expect(noteLinks(menu)).toBe(1);
    expect(noteLinks("Moved from www.a.de to HTTP://b.de/new")).toBe(2);
    expect(noteLinks("Closed since the summer, the sign is gone")).toBe(0);
    // looks like OSM, goes elsewhere
    expect(noteLinks("see https://openstreetmap.org@spam.example/x")).toBe(1);
    // glued to a word, another scheme, user content on openstreetmap.org
    expect(noteLinks("_https://a.example 1https://b.example buy_www.c.example")).toBe(3);
    expect(noteLinks("ftp://spam.example/list")).toBe(1);
    expect(noteLinks("https://www.openstreetmap.org/user/someone/diary/1")).toBe(1);
    expect(
      noteLinks("https://www.openstreetmap.org/way/42/ and www.openstreetmap.org/relation/7"),
    ).toBe(0);
    expect(validateNote({ lat: 50.94, lon: 6.96, text: menu })).toMatchObject({ text: menu });
    expect(
      validateNote({
        lat: 50.94,
        lon: 6.96,
        text: "cheap https://a.example https://b.example www.c.example https://d.example https://e.example https://f.example",
      }),
    ).toBe("too many links");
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
        linkLimiter: new NoteLimiter(1, 10),
        osmApi: "https://api.openstreetmap.org",
        fetch: fakeFetch,
      },
    });
    const res = await app.request("/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-ip": "1.2.3.4" },
      body: JSON.stringify({ lat: 50.94, lon: 6.96, text: "The café moved to Domkloster 4" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 4711, url: "https://www.openstreetmap.org/note/4711" });
    expect(calls[0]?.url).toBe("https://api.openstreetmap.org/api/0.6/notes.json");
    expect(calls[0]?.body).toContain("text=The+caf%C3%A9+moved");
  });

  it("sends fewer notes with a link than without", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ properties: { id: 1 } }), { status: 200 })) as typeof fetch;
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      notes: {
        limiter: new NoteLimiter(),
        linkLimiter: new NoteLimiter(1, 10),
        osmApi: "https://api.openstreetmap.org",
        fetch: fakeFetch,
      },
    });
    const post = (text: string) =>
      app.request("/v1/notes", {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-ip": "1.2.3.4" },
        body: JSON.stringify({ lat: 50.94, lon: 6.96, text }),
      });
    expect((await post("Menu: https://example.com/karte")).status).toBe(200);
    expect((await post("Menu: https://example.com/karte2")).status).toBe(429);
    // without a link the usual limit applies
    expect((await post("The entrance is around the corner")).status).toBe(200);
  });

  it("a note the general limit refuses leaves the link notes alone", async () => {
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ properties: { id: 1 } }), { status: 200 })) as typeof fetch;
    const app = createApp({
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
      notes: {
        limiter: new NoteLimiter(1, 10),
        linkLimiter: new NoteLimiter(1, 1),
        osmApi: "https://api.openstreetmap.org",
        fetch: fakeFetch,
      },
    });
    const post = (ip: string, text: string) =>
      app.request("/v1/notes", {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-ip": ip },
        body: JSON.stringify({ lat: 50.94, lon: 6.96, text }),
      });
    expect((await post("1.2.3.4", "The entrance is around the corner")).status).toBe(200);
    // over the general limit: refused before it counts as the day's one link note
    expect((await post("1.2.3.4", "Menu: https://example.com/karte")).status).toBe(429);
    expect((await post("5.6.7.8", "Menu: https://example.com/karte")).status).toBe(200);
  });
});
