import { decodePolyline, encodePolyline, simplifyLine } from "@openwebmap/shared/polyline";
import { describe, expect, it } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import { stateFromUrl } from "../lib/url.ts";
import {
  clampEmbedSize,
  directionsQuery,
  embedSnippet,
  embedUrl,
  encodeShape,
  hashOfView,
  parseEmbed,
  viewFromHash,
} from "./params.ts";

/** A winding road of `n` points (some 14 m apart) from Köln eastwards. */
function line(n: number): LngLat[] {
  return Array.from(
    { length: n },
    (_, i): LngLat => [6.95 + i * 0.0002, 50.94 + 0.05 * Math.sin(i / 300)],
  );
}

describe("parseEmbed", () => {
  it("keeps bars in names on the embedded route and in directions to one place", () => {
    const query = "?dir=;6,50;7,51&names=%7CA%257CB%7CStation&nameEsc=1";
    const embed = parseEmbed(new URL(embedUrl(`https://openwebmap.org/${query}`)).search);
    expect(embed.content).toMatchObject({
      kind: "route",
      waypoints: [{ name: "A|B" }, { name: "Station" }],
    });
    expect(stateFromUrl(embed.appQuery).waypoints[1]?.name).toBe("A|B");
    const trip = stateFromUrl(directionsQuery([6, 50], "A|B"));
    expect(trip.waypoints[0]).toBeNull();
    expect(trip.waypoints[1]?.name).toBe("A|B");
  });

  it("reads a place, and passes the app's parameters on to the larger map", () => {
    const e = parseEmbed(
      "?place=6.958,50.941&name=K%C3%B6lner+Dom&osm=w4532022&cat=amenity=place_of_worship&theme=dark",
    );
    expect(e.content).toEqual({ kind: "place", lngLat: [6.958, 50.941], name: "Kölner Dom" });
    expect(e.theme).toBe("dark");
    const app = new URLSearchParams(e.appQuery);
    expect(app.get("osm")).toBe("w4532022");
    expect(app.get("cat")).toBe("amenity=place_of_worship");
    expect(app.has("theme")).toBe(false);
  });

  it("reads a route with its shape, without the shape in the app link", () => {
    const shape = line(20);
    const url = new URL(
      embedUrl(
        "https://openwebmap.org/?dir=6.95,50.94;6.97,50.94&names=A|B&mode=bicycle&bike=road",
        {
          shape,
        },
      ),
    );
    const e = parseEmbed(url.search);
    expect(e.content.kind).toBe("route");
    if (e.content.kind !== "route") return;
    expect(e.content.waypoints).toEqual([
      { lngLat: [6.95, 50.94], name: "A" },
      { lngLat: [6.97, 50.94], name: "B" },
    ]);
    expect(e.content.shape.length).toBeGreaterThanOrEqual(2);
    const app = new URLSearchParams(e.appQuery);
    expect(app.get("bike")).toBe("road");
    expect(app.get("mode")).toBe("bicycle");
    expect(app.has("shape")).toBe(false);
  });

  it("draws no line from a broken or missing shape, but keeps the stops", () => {
    for (const shape of ["", "not a polyline!", "_p~iF"]) {
      const e = parseEmbed(`?dir=6.95,50.94;6.97,50.94&shape=${encodeURIComponent(shape)}`);
      expect(e.content).toMatchObject({ kind: "route", shape: [] });
    }
  });

  it("falls back to just the map for anything else", () => {
    expect(parseEmbed("").content).toEqual({ kind: "view" });
    expect(parseEmbed("?place=abc").content).toEqual({ kind: "view" });
    expect(parseEmbed("?dir=6.95,50.94").content).toEqual({ kind: "view" });
    expect(parseEmbed("?theme=purple").theme).toBeUndefined();
  });

  it("never passes a live-location id or a test drive on", () => {
    const e = parseEmbed("?place=6.9,50.9&live=abc&simulate=1&rules=shared");
    expect(e.appQuery).toBe("place=6.9%2C50.9");
  });
});

describe("embedUrl", () => {
  it("is the app link on /embed, without the private keys", () => {
    const url = new URL(
      embedUrl("https://openwebmap.org/?place=6.9,50.9&name=X&live=secret#map=15/50.9/6.9", {
        theme: "light",
      }),
    );
    expect(url.pathname).toBe("/embed");
    expect(url.searchParams.get("place")).toBe("6.9,50.9");
    expect(url.searchParams.get("theme")).toBe("light");
    expect(url.searchParams.has("live")).toBe(false);
    // a place is centred by the embed itself
    expect(url.hash).toBe("");
  });

  it("keeps the view of a plain map link", () => {
    expect(new URL(embedUrl("https://openwebmap.org/#map=12/52.5/13.4")).hash).toBe(
      "#map=12/52.5/13.4",
    );
  });
});

describe("encodeShape", () => {
  it("keeps a city trip exact to a few metres", () => {
    const shape = line(3000);
    const encoded = encodeShape(shape);
    expect(encoded).toBe(encodePolyline(simplifyLine(shape, 2), 5));
    expect(decodePolyline(encoded, 5).length).toBeGreaterThan(20);
  });

  it("simplifies a long route until it fits the limit", () => {
    const shape = line(20_000);
    const encoded = encodeShape(shape, 2000);
    expect(encoded.length).toBeLessThanOrEqual(2000);
    const decoded = decodePolyline(encoded, 5);
    expect(decoded[0]).toEqual([6.95, 50.94]);
    const last = decoded.at(-1) as LngLat;
    expect(last[0]).toBeCloseTo((shape.at(-1) as LngLat)[0], 5);
  });
});

describe("embedSnippet", () => {
  it("escapes the address and the title", () => {
    const html = embedSnippet({
      src: 'https://openwebmap.org/embed?place=1,2&name=a"b',
      width: 600,
      height: 450,
      title: 'Map: <Café "Zum Löwen">',
    });
    expect(html).toBe(
      '<iframe src="https://openwebmap.org/embed?place=1,2&amp;name=a&quot;b" width="600" height="450" ' +
        'style="border:0" loading="lazy" ' +
        'title="Map: &lt;Café &quot;Zum Löwen&quot;&gt;"></iframe>',
    );
  });

  it("keeps custom sizes reasonable", () => {
    expect(clampEmbedSize(50, 600)).toBe(150);
    expect(clampEmbedSize(5000, 600)).toBe(1920);
    expect(clampEmbedSize(Number.NaN, 600)).toBe(600);
    expect(clampEmbedSize(640.4, 600)).toBe(640);
  });
});

describe("views and links", () => {
  it("reads and writes the app's #map hash", () => {
    expect(viewFromHash("#map=14.5/50.94/6.96")).toEqual({ center: [6.96, 50.94], zoom: 14.5 });
    expect(viewFromHash("#map=14/x/6")).toBeUndefined();
    expect(viewFromHash("")).toBeUndefined();
    expect(hashOfView({ center: [6.96, 50.94], zoom: 14.5 })).toBe("#map=14.50/50.94000/6.96000");
  });

  it("opens directions to the place with the start left empty", () => {
    const q = new URLSearchParams(directionsQuery([6.958, 50.941], "Dom"));
    expect(q.get("dir")).toBe(";6.958000,50.941000");
    expect(q.get("names")).toBe("|Dom");
  });
});
