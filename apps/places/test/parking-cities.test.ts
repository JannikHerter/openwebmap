import { zoneAt } from "@openwebmap/shared/zone-at";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OccupancyHistory } from "../src/occupancy-history.ts";
import { publicUtrecht } from "../src/parking/directories.ts";
import { local } from "../src/parking/readings.ts";
import utrechtIds from "../src/parking/utrecht.json" with { type: "json" };
import { ParkingStore } from "../src/parking.ts";
import { createApp } from "../src/server.ts";

// Small invented examples in the publishers' formats. All clocks refer to Sunday morning.
const stamp = "2026-12-27T09:00:00+00:00";
const now = Date.parse(stamp);
afterEach(() => {
  vi.useRealTimers();
});

function setup(id: string) {
  vi.useFakeTimers({ now });
  const history = new OccupancyHistory();
  const store = new ParkingStore("test", fetch, undefined, history);
  const poll = store.polls.find((p) => p.source.id === id);
  if (!poll) throw new Error(id);
  const refresh = (body: unknown) =>
    poll.refresh(
      async () => (typeof body === "string" ? new Response(body) : Response.json(body)),
      "test",
      history,
    );
  return { store, history, poll, refresh, sites: () => poll.current.map((c) => c.site) };
}

describe("public parking counters", () => {
  it("withdraws closed, disconnected, subscribers-only and invalid counters before learning or serving", async () => {
    const { store, refresh, history, sites, poll } = setup("bordeaux");
    const row = {
      gid: "1",
      nom: "Centre",
      geo_point_2d: { lon: -0.6, lat: 44.85 },
      connecte: 1,
      etat: "LIBRE",
      ta_type: "PAYANT_TARIF_HORAIRE",
      total: 60,
      libres: 12,
      mdate: stamp,
    };
    const invalid = [
      { connecte: 0 },
      { etat: "FERME" },
      { etat: "ABONNES" },
      { ta_type: "PAYANT_RESERVE_ABONNES" },
      { etat: "COMPLET" },
      { libres: -1 },
      { libres: 61 },
      { libres: null },
      { libres: 2.5 },
      { total: 0 },
      { total: undefined },
      { geo_point_2d: { lon: 44.85, lat: -0.6 } },
      { mdate: "2026-12-27T08:45:00Z" },
      { mdate: "2026-12-27T10:00:00Z" },
      { mdate: "2026-12-27T09:00:00" },
    ];
    await refresh([
      row,
      ...invalid.map((v, i) => ({ ...row, gid: String(i + 10), ...v })),
      { ...row, gid: "2", ta_type: "PAYANT_TARIF_PARC_RELAIS", etat: "COMPLET", libres: 0 },
      { ...row, gid: "3" },
      { ...row, gid: "3", libres: 10 },
    ]);
    expect(sites()).toMatchObject([
      { id: "city:bordeaux.1", free: 12 },
      { id: "city:bordeaux.2", free: 0 },
    ]);
    expect(history.size).toBe(2);
    expect(poll.feed.status).toMatchObject({ itemCount: 2, dataAt: "2026-12-27T09:00:00.000Z" });
    const before = history.serialize();
    await refresh([row]);
    expect(history.serialize()).toBe(before);
    expect((await store.inBbox(-0.7, 44.8, -0.5, 44.9, true)).sites).toMatchObject([
      { publisher: "Bordeaux Métropole (Licence Ouverte 2.0), modified · 2026-12-27" },
    ]);
    expect((await store.inBbox(0, 0, 0.1, 0.1)).sites).toEqual([]);
    await expect(
      poll.refresh(async () => new Response(null, { status: 503 }), "test"),
    ).rejects.toThrow("503");
    vi.setSystemTime(now + 15 * 60_000);
    expect((await store.inBbox(-0.7, 44.8, -0.5, 44.9)).sites).toEqual([]);
  });

  it("drops closed Basel sites even if they report zero or a plausible free count", async () => {
    const { refresh, sites } = setup("basel");
    const g = {
      id: "west",
      title: "West",
      status: "offen",
      published: stamp,
      geo_point_2d: { lat: 47.55, lon: 7.6 },
      total: 20,
      free: 0,
    };
    await refresh([
      g,
      { ...g, id: "east", status: "zu" },
      { ...g, id: "north", status: "zu", free: 7 },
      { ...g, id: "south", geo_point_2d: null },
    ]);
    expect(sites()).toMatchObject([{ id: "city:basel.west", free: 0 }]);
    await expect(refresh([{ ...g, status: "zu" }])).rejects.toThrow();
    expect(sites()).toEqual([]);
  });

  it("uses the Turin interval end and never converts a missing Free into full", async () => {
    const { refresh, sites } = setup("turin");
    const pk = 'Name="A &amp; B" Total="100" lat="45.07" lng="7.69"';
    await refresh(`<traffic_data end_time="${stamp}"><PK_data ID="1" status="1" Free="15" ${pk}/>
      <PK_data ID="2" status="1" ${pk}/><PK_data ID="3" status="0" Free="0" ${pk}/><PK_data ID="4" status="1" Name="East Camper" lat="45.07" lng="7.69" Free="7" Total="18"/></traffic_data>`);
    expect(sites()).toMatchObject([
      { name: "A & B", lngLat: [7.69, 45.07], free: 15, updated: new Date(now).toISOString() },
    ]);
  });

  it("converts local times, rejecting both a missing hour and a repeated hour", () => {
    expect(local("2026-07-12T10:05", "Europe/Dublin")).toBe(Date.parse("2026-07-12T09:05Z"));
    expect(local("2026-07-12T10:05", "Europe/Rome")).toBe(Date.parse("2026-07-12T08:05Z"));
    expect(local("2026-03-29T02:05", "Europe/Rome")).toBeNaN();
    expect(local("2026-10-25T02:05", "Europe/Rome")).toBeNaN();
  });

  it("uses Bologna's actual local clock and checks the public total", async () => {
    const { refresh, store, sites } = setup("bologna");
    // The operator publishes every ten minutes. We can poll just before an update.
    vi.setSystemTime(now + 9 * 60_000);
    const r = {
      guid: "abc",
      parcheggio: "Nord",
      data: "2026-12-27T10:00:00+00:00",
      posti_liberi: 20,
      posti_occupati: 30,
      posti_totali: 50,
      coordinate: { lon: 11.35, lat: 44.5 },
    };
    await refresh([r, { ...r, guid: "def", posti_occupati: 20 }]);
    expect(sites()).toMatchObject([
      { id: "city:bologna.abc", updated: new Date(now).toISOString() },
    ]);
    const visible = async () => (await store.inBbox(11.3, 44.4, 11.4, 44.6)).sites;
    vi.advanceTimersByTime(10 * 60_000);
    expect(await visible()).toHaveLength(1);
    vi.setSystemTime(now + 25 * 60_000);
    expect(await visible()).toEqual([]);
  });

  it("honours Cork's Sunday schedule even when there are free spaces before opening and after closing", async () => {
    const { refresh, store, sites } = setup("cork");
    const r = {
      identifier: 1,
      name: "Garage",
      longitude: -8.47,
      latitude: 51.9,
      spaces: 50,
      free_spaces: 49,
      date: "2026-12-27T09:00:00",
      opening_times: "24/7",
    };
    const timed = {
      ...r,
      identifier: 2,
      opening_times: "Monday - Saturday 07.30 -00.00, Sunday 11.30 - 21.30",
    };
    await refresh({
      result: {
        records: [
          r,
          timed,
          { ...r, identifier: 3, opening_times: "Monday - Saturday 06:45 - 20:00" },
        ],
      },
    });
    expect(sites()).toMatchObject([{ id: "city:cork.1" }]);
    vi.setSystemTime(Date.parse("2026-12-27T21:29:00Z"));
    await refresh({ result: { records: [{ ...timed, date: "2026-12-27T21:29:00" }] } });
    expect(sites()).toMatchObject([{ id: "city:cork.2" }]);
    vi.advanceTimersByTime(60_000);
    expect((await store.inBbox(-8.5, 51.8, -8.4, 52)).sites).toEqual([]);
  });

  it("does not invent capacities from Salzburg percentages or Stavanger text", async () => {
    const at = setup("salzburg");
    const feature = {
      geometry: { type: "Point", coordinates: [13.04, 47.8] },
      properties: {
        ID: 1,
        BEZEICHNUNG: "Garage",
        FREIE_PLAETZE_STATUS: 2,
        FREIE_PLAETZE: "42 (26%)",
        BELEGUNG_AKTUALISIERT: "27.12.2026 10:00",
        DATENQUELLE_NAME: "Yunex-Traffic",
      },
    };
    await at.refresh({ features: [feature] });
    expect(at.sites()).toMatchObject([
      { free: 42, publisher: expect.stringContaining("Yunex-Traffic") },
    ]);
    expect(at.sites()[0]?.capacity).toBeUndefined();
    const no = setup("stavanger");
    const row = {
      Sted: "P Nord",
      Latitude: "58.97",
      Longitude: "5.73",
      Dato: "27.12.2026",
      Klokkeslett: "10:00",
      Antall_ledige_plasser: "12",
    };
    await no.refresh([row, { ...row, Sted: "P East", Antall_ledige_plasser: "Open" }]);
    expect(no.sites()).toMatchObject([{ free: 12, id: "city:stavanger.p-nord" }]);
    expect(no.history.size).toBe(0);
  });

  it("keeps live Rijeka garages only and rejects València's negative sentinels", async () => {
    const hr = setup("rijeka");
    const p = {
      parking_id: 9,
      kapacitet: 20,
      slobodno: 5,
      live_status: true,
      status_sustava: "OK",
      lokacija: { lat: 45.32, lng: 14.44 },
      last_update_date: "27.12.2026",
      last_update_time: "10:00",
    };
    const row = {
      category: "Garaže i zatvorena parkirališta",
      parking_name: "Centar",
      parking_data: p,
    };
    await hr.refresh([
      row,
      { ...row, parking_data: { ...p, live_status: false } },
      { ...row, parking_data: { ...p, status_sustava: "ERROR" } },
    ]);
    expect(hr.sites()).toMatchObject([{ free: 5 }]);
    const es = setup("valencia");
    const properties = {
      nombre: "Centre",
      id_aparcamiento: 7,
      plazastota: 90,
      plazaslibr: 20,
      ultima_mod: now,
    };
    await es.refresh({
      features: [20, -1, -2].map((plazaslibr) => ({
        geometry: { type: "Point", coordinates: [-0.38, 39.46] },
        properties: { ...properties, plazaslibr },
      })),
    });
    expect(es.sites()).toMatchObject([{ free: 20 }]);
  });

  it("reads Hamburg WFS members in EPSG:4326 axis order even when numberReturned is zero", async () => {
    const { refresh, sites } = setup("hamburg");
    await refresh(`<wfs:FeatureCollection numberReturned="0"><wfs:member><de.hh.up:parkhaeuser gml:id="garage.1">
      <name>West</name><status>frei</status><frei>12</frei><gesamt>40</gesamt><received>27.12.2026, 10:00</received>
      <position><gml:Point srsName="urn:ogc:def:crs:EPSG::4326"><gml:pos>53.55 9.99</gml:pos></gml:Point></position>
      </de.hh.up:parkhaeuser></wfs:member></wfs:FeatureCollection>`);
    expect(sites()).toMatchObject([{ id: "city:hamburg.garage.1", lngLat: [9.99, 53.55] }]);
  });

  it("does not present ambiguous Gdynia zeros as full", async () => {
    const { refresh, sites } = setup("gdynia");
    const row = (
      n: number,
    ) => `<parkingRecord><parkingName><values><value>Park</value></values></parkingName>
      <parkingRecordVersionTime>2026-12-27T10:00:00</parkingRecordVersionTime><parkingNumberOfSpaces>${n}</parkingNumberOfSpaces>
      <parkingLocation><pointByCoordinates><pointCoordinates><latitude>54.51</latitude><longitude>18.54</longitude></pointCoordinates></pointByCoordinates></parkingLocation></parkingRecord>`;
    await refresh(
      `<d2LogicalModel><payloadPublication><headerInformation><informationStatus>real</informationStatus></headerInformation><parkingTable>${row(0)}${row(50)}</parkingTable></payloadPublication></d2LogicalModel>`,
    );
    expect(sites()).toMatchObject([{ free: 50 }]);
  });

  it("serves only STAR's ordinary rider quota, withdraws closures and keeps no history", async () => {
    const { refresh, store, history, poll } = setup("star");
    const row = {
      idparc: "A",
      nom: "Nord",
      coordonnees: { lon: -1.65, lat: 48.1 },
      lastupdate: stamp,
      etatouverture: "OUVERT",
      etatremplissage: "LIBRE",
      capaciteparking: 90,
      capacitesoliste: 70,
      jrdinfosoliste: 12,
      capacitecovoiturage: 0,
      jrdinfocovoiturage: 22,
      jrdinfoelectrique: 5,
      jrdinfopmr: 3,
    };
    const app = createApp({
      parking: store,
      userAgent: "test",
      secret: "s",
      publicPrefix: "/api/places",
      images: {} as never,
    });
    const url = `/v1/parking?cachedBbox=${poll.source.bounds.join(",")}`;
    const snapshot = async () => (await app.request(`${url}&riders=1`)).json();
    await refresh([
      row,
      { ...row, idparc: "B", etatremplissage: "COMPLET", jrdinfosoliste: 0 },
      { ...row, idparc: "C", etatremplissage: "COMPLET" },
      { ...row, idparc: "D", etatremplissage: "" },
      { ...row, idparc: "E", jrdinfosoliste: 71 },
      { ...row, idparc: "F", jrdinfosoliste: null },
    ]);
    expect(await (await app.request(url)).json()).toEqual({ sites: [] });
    expect(await snapshot()).toMatchObject({
      sites: [
        {
          id: "city:star.A",
          name: "P+R Nord",
          standardSpacesFor: "STAR",
          capacity: 70,
          free: 12,
          publisher: "STAR – Keolis Rennes (ODbL 1.0), modified · 2026-12-27",
          licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
        },
        { id: "city:star.B", free: 0 },
      ],
    });
    expect(history.size).toBe(0);
    const closed = { ...row, etatouverture: "FERME" };
    await refresh([closed]);
    expect(await snapshot()).toEqual({ sites: [] });
    expect(poll.feed.status.itemCount).toBe(0);
    vi.setSystemTime(now + 15 * 60_000);
    await expect(refresh([closed])).rejects.toThrow();
  });

  it("leaves STAR alone until its shared daily quota resets, then resumes polling", async () => {
    const { poll } = setup("star");
    const reset_time = "2026-12-28T00:00:00Z";
    const ask = vi.fn(async () => Response.json({ errorcode: 10003, reset_time }, { status: 429 }));
    await expect(poll.refresh(ask, "test")).rejects.toThrow("429");
    vi.setSystemTime(Date.parse(reset_time) - 1);
    await poll.refresh(ask, "test");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(poll.feed.status.lastError).toContain("429");
    vi.setSystemTime(Date.parse(reset_time));
    await poll.refresh(
      async () => Response.json([{ etatouverture: "FERME", lastupdate: reset_time }]),
      "test",
    );
    expect(poll.feed.status.lastSuccessAt).toBe("2026-12-28T00:00:00.000Z");
  });

  it("dates Strasbourg by the SIRAC clock and respects the sign even before zero", async () => {
    const { refresh, sites, store } = setup("strasbourg");
    const row = {
      ident: 1,
      nom_parking: "Parking Nord",
      position: { lon: 7.72, lat: 48.57 },
      parking_relais: "oui",
      ts: "2026-12-27T09:52:30+00:00",
      etat: 1,
      infousager: "20",
      total: 80,
      libre: 23,
    };
    await refresh([
      row,
      { ...row, ident: 2, infousager: "COMPLET", libre: 3 },
      { ...row, ident: 3, etat: 3, libre: 0, infousager: "COMPLET" },
      { ...row, ident: 4, etat: 0, libre: 0 },
      { ...row, ident: 5, etat: 2 },
      { ...row, ident: 6, infousager: "COMPLET", libre: -1 },
      { ...row, ident: 7, ts: "2026-12-27T09:40:00+00:00" },
      { ...row, ident: 8, ts: "2026-12-27T10:05:00+00:00" },
    ]);
    expect(sites()).toMatchObject([
      {
        id: "city:strasbourg.1",
        name: "P+R Nord",
        free: 23,
        updated: "2026-12-27T08:52:30.000Z",
        publisher: "Eurométropole de Strasbourg (Licence Ouverte 1.0), modified · 2026-12-27",
      },
      { id: "city:strasbourg.2", free: 0 },
      { id: "city:strasbourg.3", free: 0 },
    ]);
    vi.setSystemTime(now + 13 * 60_000);
    expect((await store.inBbox(7.7, 48.5, 7.8, 48.6)).sites).toEqual([]);
    vi.setSystemTime(Date.parse("2026-07-12T08:00:00Z"));
    await refresh([{ ...row, ts: "2026-07-12T09:52:30+00:00" }]);
    expect(sites()[0]?.updated).toBe("2026-07-12T07:52:30.000Z");
  });

  it("respects Nantes's full threshold, skips subscriber-only counts and keeps it out of history", async () => {
    const { refresh, history, sites } = setup("nantes");
    const row = {
      grp_identifiant: 1,
      grp_nom: "Centre",
      grp_statut: 5,
      grp_disponible: 4,
      grp_exploitation: 200,
      grp_complet: 5,
      grp_horodatage: stamp,
      location: { lon: -1.55, lat: 47.21 },
    };
    await refresh([row, { ...row, grp_identifiant: 2, grp_statut: 2 }]);
    expect(sites()).toMatchObject([{ free: 0 }]);
    expect(history.size).toBe(0);
  });
});

describe("parking directories", () => {
  it("joins Fintraffic by ID and reports one public car count without adding commuter or bike quotas", async () => {
    const { poll, sites, store, history } = setup("fintraffic");
    const location = { type: "Polygon", bbox: [24.8, 60.17, 24.802, 60.172] };
    const garage = {
      id: 1,
      name: { fi: "Halli" },
      type: "CAR",
      status: "IN_OPERATION",
      usages: ["COMMERCIAL", "PARK_AND_RIDE"],
      location,
      ports: [],
    };
    const commuter = { ...garage, id: 2, usages: ["PARK_AND_RIDE"] };
    const row = {
      facilityId: 1,
      usage: "COMMERCIAL",
      capacityType: "CAR",
      timestamp: "2026-12-27T11:00:00+02:00",
      openNow: true,
      spacesAvailable: 50,
      capacity: 70,
    };
    let directories = 0;
    const fetchImpl: typeof fetch = async (url, options) => {
      expect(new Headers(options?.headers).get("Digitraffic-User")).toBe("OpenWebMap/1.0");
      if (String(url).includes("facilities?")) {
        directories++;
        return Response.json({ results: [garage, commuter], hasMore: false });
      }
      return Response.json([
        row,
        { ...row, usage: "PARK_AND_RIDE" },
        { ...row, capacityType: "BICYCLE" },
        { ...row, facilityId: 2, usage: "PARK_AND_RIDE", spacesAvailable: 20 },
        { ...row, facilityId: 2, usage: "PARK_AND_RIDE", openNow: false },
        { ...row, facilityId: 3 },
      ]);
    };
    await poll.refresh(fetchImpl, "test");
    await poll.refresh(fetchImpl, "test");
    expect(directories).toBe(1);
    expect(sites()).toMatchObject([
      { id: "city:fintraffic.1.public", free: 50, capacity: 70 },
      { id: "city:fintraffic.2.pr", name: "P+R Halli", free: 20 },
    ]);
    const typical = vi.spyOn(history, "typical");
    store.typical("city:fintraffic.1.public");
    expect(typical).toHaveBeenCalledWith("city:fintraffic.1.public", zoneAt([24.801, 60.171]));
  });

  it("intersects public Utrecht IDs without a runtime request to the municipal file", async () => {
    const { poll, sites, store } = setup("utrecht");
    const base = "https://opendata.technolution.nl/opendata/parkingdata/v1";
    const facility = (identifier: string) => ({
      identifier,
      name: "Centre - Centre",
      limitedAccess: false,
      dynamicDataUrl: `${base}/dynamic/${identifier}`,
      locationForDisplay: { coordinatesType: "WGS84", longitude: 5.11, latitude: 52.09 },
    });
    const [first, restricted, outside, insecure, mismatch] = utrechtIds.slice(0, 5).map(facility);
    if (!first || !restricted || !outside || !insecure || !mismatch) throw new Error("Missing IDs");
    const directory = {
      parkingFacilities: [
        first,
        { ...restricted, limitedAccess: true },
        { ...outside, locationForDisplay: { ...outside.locationForDisplay, longitude: 6.16 } },
        { ...insecure, dynamicDataUrl: insecure.dynamicDataUrl.replace("https:", "http:") },
        mismatch,
      ],
    };
    expect(publicUtrecht(directory, "municipal").map((f) => f.identifier)).toEqual([
      first.identifier,
      insecure.identifier,
      mismatch.identifier,
    ]);
    const seen: string[] = [];
    await poll.refresh(async (url) => {
      seen.push(String(url));
      if (url === base)
        return Response.json({
          parkingFacilities: [
            ...directory.parkingFacilities,
            facility("89a90ce3-ff9b-44fc-b459-bb0cb7ce3c66"),
          ],
        });
      return Response.json({
        parkingFacilityDynamicInformation: {
          identifier: first.identifier,
          facilityActualStatus: {
            open: true,
            full: false,
            parkingCapacity: 20,
            vacantSpaces: 2,
            lastUpdated: now / 1000,
          },
        },
      });
    }, "test");
    expect(seen).toEqual([base, first.dynamicDataUrl, mismatch.dynamicDataUrl]);
    expect(sites()).toMatchObject([
      {
        name: "Centre",
        free: 2,
        publisher: "Gemeente Utrecht / P-route (CC0 1.0), modified · 2026-12-27",
      },
    ]);

    // A cached RDW listing with no count must give way to the city's live count.
    const twin = {
      id: "rdw:other",
      source: "rdw",
      name: "Garage Centre",
      lngLat: [5.11, 52.09],
      capacity: 20,
    };
    Object.assign(store, { nl: [twin] });
    expect((await store.inBbox(...poll.source.bounds, true)).sites).toEqual(sites());
  });
});
