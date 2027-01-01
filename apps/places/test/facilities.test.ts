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

const tap = {
  ID: "1",
  DESC_CLASIFICACION: "Fuentes de beber",
  UBICACION: "ZV",
  USO: "PERSONAS_Y_MASCOTAS",
  ESTADO: "OPERATIVO",
  SISTEMA_COORD: "ETRS89",
  COORD_GIS_X: "440000",
  COORD_GIS_Y: "4474000",
  LONGITUD: -3.70719912,
  LATITUD: 40.41446049,
  NOM_VIA: "Plaza",
  DIRECCION_AUX: "Recinto cerrado/vallado",
  MODELO: "FUENTE_ACCESIBLE",
};
const madridWater = source("madrid-drinking_water");
const madridWc = source("madrid-toilets");
const edition = "2026-12-28";
const wcHeader =
  "\uFEFFCODIGO ASEO;CODIGO J.M.;DISTRITO;VIAL;DIRECCION;NUMERO;ANT/DES/ESQ. ;COORD UTM ETRS89 X;COORD UTM ETRS89 Y;FECHA PUESTA EN SERVICIO;LATITUD;LONGITUD;NOMBRE;;";
const wcRow =
  '020001ASW;1;CENTRO;PARQUE;CENTRAL;;"JUNTO A ""A;B""";440000;4474000;16/01/2017;40.41446049;-3.70719912;PARQUE CENTRAL,;;';

test("Madrid requires human use and a known state, retains outages and checks both positions", () => {
  const rows = [
    {},
    { ESTADO: "CERRADA_TEMPORALMENT" },
    { ESTADO: "FUERA_DE_SERVICIO" },
    { LATITUD: null, LONGITUD: null, USO: "PERSONAS", UBICACION: "VP", DIRECCION_AUX: null },
    { ESTADO: "NUEVO" },
    { USO: "MASCOTAS" },
    { USO: "" },
    { UBICACION: "" },
    { LATITUD: null },
    { LATITUD: 40.42 },
    { COORD_GIS_X: "" },
    { SISTEMA_COORD: "other" },
    { FECHA_INSTALACION: "2027-01-01T00:00:00.000" },
    { DESC_CLASIFICACION: "Ornamental" },
  ].map((p, i) => ({ ...tap, ID: String(i + 1), ...p }));
  const sites = parseFacilities(madridWater, JSON.stringify(rows), edition);
  expect(sites.map((s) => s.report)).toEqual(
    [true, false, false, true].map((working) => ({ date: edition, working })),
  );
  expect(sites[0]).toMatchObject({
    location: "Plaza · Recinto cerrado/vallado",
    access: "El acceso puede depender del horario del recinto · Personas y mascotas",
  });
  expect(sites[1]?.access).toContain("Cierre temporal");
  expect(sites[3]?.access).toBe("");
  expect(sites[3]?.lngLat[0]).toBeCloseTo(tap.LONGITUD, 7);
  expect(sites[3]?.lngLat[1]).toBeCloseTo(tap.LATITUD, 7);
});

test("Madrid WC commissioning isn't a service report, and disagreeing coordinates never become pins", () => {
  const csv = [
    wcHeader,
    wcRow,
    wcRow.replace("440000", "440011"),
    wcRow.replace("2017", "2027"),
    wcRow.replace("-3.70719912", ""),
  ].join("\r\n");
  const sites = parseFacilities(madridWc, csv, edition);
  expect(sites).toMatchObject([
    {
      id: "facility:madrid-toilets:020001ASW",
      location: 'PARQUE CENTRAL · JUNTO A "A;B"',
      access:
        "Gratuito · Uso temporizado · Diseño universal · Cambiador de bebés · El acceso puede depender del horario del recinto",
    },
  ]);
  expect(sites[0]?.report).toBeUndefined();
  expect(() => parseFacilities(madridWc, csv.replace("LATITUD", "LAT"), edition)).toThrow(
    /columns/,
  );
  expect(() => parseFacilities(madridWc, csv.slice(0, -1), edition)).toThrow(/CSV row/);
});

const rights = {
  license_id: "cc-by",
  license_url: "https://creativecommons.org/licenses/by/4.0/legalcode.es",
};
function catalog(register: typeof madridWc, body: string, last_modified: string) {
  const id = new URL(register.url).searchParams.get("id");
  const water = register === madridWater;
  const resource = water ? id : "300103-3-aseos-publicos-operativos-csv";
  const url = `https://datos.madrid.es/dataset/${id}/resource/${resource}/download/${water ? "today.json" : "nov.csv"}`;
  const file = {
    id: resource,
    ...rights,
    state: "active",
    format: water ? "JSON" : "CSV",
    url,
    last_modified,
    size: Buffer.byteLength(body),
  };
  const json = (change: object = {}) =>
    JSON.stringify({
      success: true,
      result: { id, ...rights, resources: [{ id: "history" }, { ...file, ...change }] },
    });
  return { url, json };
}

test("Madrid follows only the matching licensed download on the city portal", () => {
  const { url, json } = catalog(madridWater, "[]", "2026-12-28T07:00:00.123456");
  for (const change of [
    { license_id: "other" },
    { license_url: "other" },
    { format: "CSV" },
    { state: "deleted" },
    { size: 5_000_001 },
    { last_modified: "2026-02-31T00:00:00" },
    { url: url.replace("madrid.es", "example.org") },
    { url: url.replace("today", "../other") },
    { url: `${url}?q=1` },
  ])
    expect(() => madridWater.resource?.(json(change))).toThrow(/Madrid/);
});

test("Madrid verifies bytes and expires water and toilets on their own publication schedules", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.setSystemTime(new Date("2026-12-28T12:00Z"));
    const water = JSON.stringify([{ ...tap, NOM_VIA: "Río" }]),
      wc = [wcHeader, wcRow].join("\r\n");
    const a = catalog(madridWater, water, "2026-12-28T06:00:00.123456");
    const b = catalog(madridWc, wc, "2026-12-16T08:00:00");
    const replies = new Map([
      [madridWater.url, a.json()],
      [a.url, water],
      [madridWc.url, b.json()],
      [b.url, wc],
    ]);
    const get = async (url: unknown) =>
      new Response(replies.get(String(url)), { status: replies.has(String(url)) ? 200 : 503 });
    const store = new FacilityStore();
    const near = () => store.nearby([tap.LONGITUD, tap.LATITUD], 1);
    await store.refresh("test", get);
    expect(near().map((f) => f.credit)).toEqual([
      expect.stringMatching(/Ayuntamiento de Madrid .*CC BY 4.0.*2026-12-28/),
      expect.stringMatching(/Ayuntamiento de Madrid .*CC BY 4.0.*2026-12-16/),
    ]);
    expect(store.paris()).toEqual([]);
    vi.advanceTimersByTime(86400000);
    replies.set(a.url, JSON.stringify([{ ...tap, NOM_VIA: "changed size" }]));
    await store.refresh("test", get);
    expect(near()[0]?.location).toContain("Río");
    vi.setSystemTime(new Date("2026-12-30T06:01Z"));
    expect(near().map((f) => f.kind)).toEqual(["toilets"]);
    replies.set(a.url, water);
    vi.setSystemTime(new Date("2027-03-16T07:59Z"));
    await store.refresh("test", get);
    expect(near().map((f) => f.kind)).toEqual(["toilets"]);
    vi.advanceTimersByTime(60000);
    expect(near()).toEqual([]);
  } finally {
    warn.mockRestore();
    vi.useRealTimers();
  }
});
