import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { registers } from "../src/facilities/registers.ts";
import { FacilityStore, parseFacilities } from "../src/facilities/store.ts";
import { ImageCache } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";

const source = (id: string) => {
  const register = registers.find((s) => s.id === id);
  if (!register) throw Error(id);
  return register;
};
const point = (properties: object, coordinates: unknown = [13.4, 52.5], type = "Point") => ({
  geometry: { type, coordinates },
  properties,
});
const geo = (id: string, ...features: unknown[]) =>
  parseFacilities(source(id), JSON.stringify({ features }));

test("Berlin preserves payment and access conditions, never infers free from null or offers urinals as toilets", () => {
  const p = {
    fid: 5,
    kategorie: "Berliner",
    standort: "Platz",
    oeffnungszeiten: "24h",
    nutzungsentgelt: 0.5,
    zahlungsart: "Karte/App",
    barrierefrei: "zum Teil",
  };
  const sites = geo(
    "berlin-toilets",
    point(p),
    point({ ...p, fid: 6, nutzungsentgelt: null }, [13.45, 52.49]),
    point({ ...p, fid: 7, symbol: "Pissoir" }),
    point({ ...p, fid: 8, oeffnungszeiten: "Mit Schlüssel während Trauerfeiern" }),
    point({ ...p, fid: 9 }, [52.5, 13.4]),
  );
  expect(sites.map((s) => s.access)).toEqual([
    "Berliner · 24h · €0.50 · Karte/App · Teilweise barrierefrei",
    "Berliner · 24h · Karte/App · Teilweise barrierefrei",
  ]);
  const water = {
    nummer: 1,
    standort: "Park",
    einschraenkungen: null,
    informationen: "Betriebszeit: Mai bis Oktober, Link: https://www.bwb.de/",
  };
  expect(
    geo(
      "berlin-drinking_water",
      point(water),
      point({ ...water, nummer: 2, einschraenkungen: "außer Betrieb" }),
    ),
  ).toMatchObject([{ access: "Mai – Oktober" }]);
});

test("Dutch taps may be daytime only or broken despite a regular type, municipal car parks require a ticket", () => {
  const tap = { ogc_fid: 1, type: "Alleen overdag bereikbaar", beschrijvi: "Watertap" };
  const row = (p: object) => point({ ...tap, ...p }, [[4.91, 52.36]], "MultiPoint");
  expect(
    geo(
      "rivm-water",
      row({}),
      row({ type: "Storing" }),
      row({ beschrijvi: "Privé kraan" }),
      row({ beschrijvi: "Tijdelijk in storing" }),
      point(
        tap,
        [
          [4.9, 52.36],
          [4.91, 52.37],
        ],
        "MultiPoint",
      ),
    ),
  ).toMatchObject([{ access: tap.type, lngLat: [4.91, 52.36] }]);
  const wc = {
    Soort: "Openbaar toilet",
    SELECTIE: "OPENBAAR",
    Openingstijden: "24 uur",
    Omschrijving: "Stadskantoor",
    Prijs_per_gebruik: 0,
  };
  expect(
    geo(
      "amsterdam-toilets",
      point(wc, [4.9, 52.37]),
      point({ ...wc, SELECTIE: "PARKEER" }, [4.91, 52.37]),
      point({ ...wc, SELECTIE: "URILIFT" }, [4.92, 52.37]),
    ),
  ).toMatchObject([{ access: "24 uur · €0.00" }]);
});

test("Graz uses decimal degrees, skips key-only toilets and rejects a changed CSV", () => {
  const csv = "\uFEFFXCoord;YCoord;OBJECTID;NAME;ANSCHRIFT;PLZ;ORT;KATEGORIE;PHI;LAM\r\n";
  const row =
    "1717786,8;5954251,2;1774;Lendplatz Markt;Lendplatz;8020;Graz;Öffentliche WC Anlagen;47,07455;15,43114";
  const graz = source("graz-toilets");
  expect(
    parseFacilities(graz, `${csv + row}\n${row.replace("Markt", "Behinderten WC")}`),
  ).toMatchObject([{ lngLat: [15.43114, 47.07455], duplicateM: 80 }]);
  expect(() => parseFacilities(graz, row)).toThrow(/columns/);
});

const wc = {
  type: "WC",
  adresse: "Parc",
  horaire: "Horaires du parc",
  statut: "Hors service",
  acces_pmr: "Oui",
  relais_bebe: "Oui",
  geo_point_2d: { lon: 2.34, lat: 48.86 },
};
test("Paris keeps park hours, drops implausible times, contradictory outages and duplicate IDs", () => {
  const toilets = source("paris-toilets");
  expect(
    parseFacilities(
      toilets,
      JSON.stringify([wc, { ...wc, horaire: "21h59 - 22h00" }]),
      "2026-12-26",
    ),
  ).toMatchObject([
    {
      access: "Horaires du parc · Accès PMR · Relais bébé",
      report: { date: "2026-12-26", working: false },
    },
  ]);
  const tap = { gid: "450085574", voie: "RUE", dispo: "OUI", geo_point_2d: wc.geo_point_2d };
  const water = source("paris-drinking_water");
  expect(
    parseFacilities(
      water,
      JSON.stringify([tap, tap, { ...tap, gid: "2", motif_ind: "APP SANS EAU" }]),
    ),
  ).toEqual([]);
  expect(() => parseFacilities(water, JSON.stringify([tap]), "", 2)).toThrow(/Incomplete/);
});

test("the register date limits availability even across failed polls, and the ODbL download stays separate", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T00:00Z"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const feeds = new FacilityStore();
    const toilets = source("paris-toilets");
    const get = vi.fn(async (url: unknown) => {
      if (url === toilets.catalog)
        return Response.json({
          metas: {
            default: {
              modified: "2026-12-15T00:00Z",
              license: "Open Database License (ODbL)",
              records_count: 1,
            },
          },
        });
      if (url === toilets.url) return Response.json([wc]);
      return new Response("", { status: 503 });
    });
    await feeds.refresh("test", get);
    const requests = get.mock.calls.length;
    await feeds.refresh("test", get);
    expect(get).toHaveBeenCalledTimes(requests);
    get.mockClear();
    vi.advanceTimersByTime(3600000);
    await feeds.refresh("test", get);
    expect(get.mock.calls.map(([url]) => url)).toContain(source("berlin-toilets").url);
    expect(get.mock.calls.map(([url]) => url)).not.toContain(toilets.catalog);
    const app = createApp({
      images: new ImageCache(tmpdir(), 0, "test"),
      userAgent: "test",
      secret: "s",
      publicPrefix: "",
      facilities: feeds,
    });
    const near = "/v1/facilities?lon=2.34&lat=48.86&km=1";
    expect(await (await app.request(near)).json()).toMatchObject([
      { location: "Parc", report: { working: false } },
    ]);
    expect((await app.request(`${near}00`)).status).toBe(400);
    expect(await (await app.request("/v1/facilities/paris")).json()).toMatchObject([
      { source: toilets.homepage, items: [{ location: "Parc" }] },
    ]);
    vi.setSystemTime(new Date("2026-12-29T00:01Z"));
    await feeds.refresh("test", get);
    expect(feeds.paris()).toEqual([]);
    expect(feeds.nearby([2.34, 48.86], 1)).toEqual([]);
  } finally {
    warn.mockRestore();
    vi.useRealTimers();
  }
});
