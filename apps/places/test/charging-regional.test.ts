import { afterEach, expect, it, vi } from "vitest";
import { belib, hamburg } from "../src/charging/city-states.ts";
import { parseEcoMovement } from "../src/charging/ecomovement.ts";
import { RegionalFeed } from "../src/charging/regional-feeds.ts";
import { letel, NetworkPoints, route220, ukPage } from "../src/charging/regional-points.ts";
import { SiteCollector } from "../src/charging/site-collector.ts";
import { ChargingStore } from "../src/charging/store.ts";

// Hand-written in the publishers' formats, checked against snapshots on 27 December 2026.
const time = "2026-12-27T09:00:00Z";
const now = Date.parse(time);
const plug = { plug: "type2", powerKw: 22, dc: false } as const;
afterEach(() => {
  vi.useRealTimers();
});

it("Hamburg counts whole groups by EVSE, never by distance or by the station alone", () => {
  const store = new ChargingStore("test");
  store.set("bnetza", [
    {
      id: "bnetza:1",
      source: "bnetza",
      lngLat: [10, 53.55],
      evseIds: "DEHHME101101,DEHHME101102",
      connectors: [{ ...plug, total: 2 }],
    },
  ]);
  const stream = (n: number, result: string, lon = 10, at = time) => ({
    name: `Ladepunkt DE*HHM*E1011*0${n}`,
    Thing: { properties: { assetID: "DE*HHM*E1011" } },
    properties: { current: "AC", connectorType: "S_TYPE_2_CEE_7_7" },
    observedArea: { type: "Point", coordinates: [lon, 53.55] },
    Observations: [{ result, phenomenonTime: at }],
  });
  const first = stream(1, "AVAILABLE");
  const query = (...others: unknown[]) => {
    const value = [first, ...others];
    store.setCity(
      hamburg(JSON.stringify({ "@iot.count": value.length, value }), now),
      new Date(now),
    );
    return store.inBbox(9.9, 53.5, 10.1, 53.6).locations;
  };
  expect(query(stream(2, "SUSPENDEDEV"))).toMatchObject([
    { source: "hamburg", connectors: [{ powerKw: 22, available: 1, total: 2 }] },
  ]);
  expect(store.along([[10, 53.55]], 100, 0, 10, new Set(["bnetza"])).locations[0]?.source).toBe(
    "bnetza",
  );
  expect(
    store.along([[10, 53.55]], 100, 0, 10, new Set(["bnetza", "hamburg"])).locations[0]?.source,
  ).toBe("hamburg");
  for (const bad of [
    stream(2, "UNKNOWN"),
    stream(3, "AVAILABLE"),
    stream(2, "AVAILABLE", 10.01),
    stream(2, "AVAILABLE", 10, "2026-12-20T09:00:00Z"),
  ])
    expect(query(bad)[0]?.source).toBe("bnetza");
  expect(query(stream(2, "AVAILABLE"), stream(2, "CHARGING"))[0]?.source).toBe("bnetza");
});

it("Belib’ fills an unreported IRVE group without changing the national records or overriding newer observations", () => {
  const store = new ChargingStore("test");
  const collector = new SiteCollector("irve", "fr");
  const points = [1, 2].map((n) => ({ id: `FRV75EPX2015${n}`, plugs: [plug] }));
  collector.add({ owner: "FRV75", lngLat: [2.38, 48.87], points });
  const irve = collector.finish();
  store.set("irve", irve);
  const coordonneesxy = { lon: 2.38, lat: 48.87 };
  const inventory = points.map(({ id }, i) => ({
    id_pdc_local: `FR*V75*EPX20*15*${i + 1}`,
    id_pdc_itinerance: id,
    coordonneesxy,
    statut_pdc: "En service",
    condition_acces: "Accès libre",
    station_deux_roues: "False",
    prise_type_2: "True",
    prise_type_combo_ccs: "False",
    prise_type_chademo: "False",
  }));
  const live = inventory.map((p, i) => ({
    id_pdc: p.id_pdc_local,
    coordonneesxy,
    statut_pdc: i ? "En maintenance" : "Disponible",
    last_updated: time,
  }));
  const query = () => store.inBbox(2.3, 48.8, 2.4, 48.9).locations[0];
  function poll() {
    store.setCity(belib(JSON.stringify(inventory), JSON.stringify(live), now), new Date(now));
  }
  poll();
  expect(query()).toMatchObject({ source: "belib", connectors: [{ available: 1 }] });
  expect(JSON.parse(irve.json(0))).not.toHaveProperty("updated");
  irve.setStatus(0, "CHARGING", now + 1000);
  expect(query()?.source).toBe("irve");
  irve.setStatus(1, "AVAILABLE", now + 1000);
  expect(query()?.source).toBe("irve");
  irve.forgetStates(0);
  if (inventory[1]) inventory[1].station_deux_roues = "True";
  poll();
  expect(query()?.source).toBe("irve");
});

const publication = (
  kind: string,
  body: string,
) => `<d2:payload xsi:type="aegi:EnergyInfrastructure${kind}Publication">
<com:publicationTime>${time}</com:publicationTime><com:publicationCreator><com:country>dk</com:country><com:nationalIdentifier>LET</com:nationalIdentifier></com:publicationCreator>
${body}</d2:payload>`;
const table = publication(
  "Table",
  `<energyInfrastructureTable><energyInfrastructureSite>
<locationReference><pointByCoordinates><pointCoordinates><latitude>57.66</latitude><longitude>10.39</longitude></pointCoordinates></pointByCoordinates></locationReference>
<applicableForVehicles><vehicleType>carOrLightVehicle</vehicleType></applicableForVehicles>
<energyInfrastructureStation><refillPoint id="DK*LET*EV570" version="a">
<currentType>ac</currentType><usageType>electricVehicle</usageType><connector><connectorType>iec62196T2</connectorType><maxPowerAtSocket>11000</maxPowerAtSocket></connector>
</refillPoint></energyInfrastructureStation></energyInfrastructureSite></energyInfrastructureTable>`,
);
const live = publication(
  "Status",
  `<energyInfrastructureSiteStatus><energyInfrastructureStationStatus>
<refillPointStatus><afac:reference id="DK*LET*EV570" version="a"/><status>available</status></refillPointStatus>
</energyInfrastructureStationStatus></energyInfrastructureSiteStatus>`,
);

it("LetEl joins the DATEX point and version, reads W and leaves unknown occupancy blank", () => {
  const site = letel(table, live, now).finish(now);
  expect(JSON.parse(site.json(0))).toMatchObject({
    connectors: [{ powerKw: 11, available: 1 }],
    updated: time,
  });
  expect(
    JSON.parse(letel(table, live.replace("available", "unknown"), now).finish(now).json(0)),
  ).not.toHaveProperty("updated");
  expect(() => letel(table, live.replace('version="a"', 'version="b"'), now).finish(now)).toThrow(
    /states/,
  );
  expect(() => letel(table, live, now + 3600000)).toThrow(/old/);
});

it("stops showing counts through an outage and stops asking when the country goes away", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const store = new ChargingStore("test");
  const served = ["dk"];
  const load = vi.fn(
    async (url: string | URL | Request) =>
      new Response(String(url).endsWith("Table") ? table : live),
  );
  const feed = new RegionalFeed("letel", store, () => served, "test", undefined, load);
  const query = () => store.inBbox(10, 57, 11, 58).locations;
  await feed.poll();
  expect(query()).toHaveLength(1);
  load.mockRejectedValue(new Error("offline"));
  vi.setSystemTime(now + 60_000);
  await expect(feed.poll()).rejects.toThrow("offline");
  expect(query()).toHaveLength(1);
  vi.setSystemTime(now + 20 * 60_000);
  await expect(feed.poll()).rejects.toThrow("offline");
  expect(query()).toHaveLength(0);
  served.pop();
  await feed.poll();
  expect(feed.feeds()).toEqual([]);
  expect(load).toHaveBeenCalledTimes(4);
});

it("Green Mobility uses only current public Route220 outlets in kW and requires agreement on availability", () => {
  const coords = { x: 11.12, y: 46.07, srid: 4326 };
  const sample = (n: number, state: string) => {
    const pcode = `IT*220*E00${n}`;
    return {
      pcode,
      scode: `${pcode}-${pcode}`,
      mperiod: 600,
      mvalidtime: "2026-12-27 08:55:00.225+0000",
      mvalue: 1,
      sorigin: "route220",
      scoordinate: coords,
      pcoordinate: coords,
      pmetadata: {
        accessType: "PUBLIC",
        accessInfo: "24/7",
        provider: "Route220",
        address: n === 7 ? "Cambiami, " : "Via Roma",
        capacity: 1,
        state,
      },
      smetadata: { outlets: [{ id: pcode, maxPower: 22, outletTypeCode: "Type2Mennekes" }] },
    };
  };
  const restricted = sample(3, "AVAILABLE");
  restricted.pmetadata.accessInfo = "Ask to owner";
  const sites = route220(
    JSON.stringify({
      data: [
        sample(1, "AVAILABLE"),
        { ...sample(2, "OCCUPIED"), mvalue: 0 },
        restricted,
        sample(7, "AVAILABLE"),
        { ...sample(4, "AVAILABLE"), mvalidtime: "2021-01-01T00:00:00Z" },
        { ...sample(5, "AVAILABLE"), sorigin: "DRIWE" },
      ],
    }),
    now,
  ).finish(now);
  expect(JSON.parse(sites.json(0)).connectors).toMatchObject([
    { powerKw: 22, total: 2, available: 1 },
  ]);
  const conflict = route220(JSON.stringify({ data: [sample(6, "UNKNOWN")] }), now).finish(now);
  expect(JSON.parse(conflict.json(0))).not.toHaveProperty("updated");
});

it("keeps UK Evolt EVSEs distinct, leaves stale counts off, and excludes restricted and Manx locations", () => {
  const evse = (uid: string) => ({
    uid,
    evse_id: `GB*SSM*E${uid}`,
    status: "AVAILABLE",
    last_updated: time,
    connectors: { standard: "type2", power_type: "AC", max_electric_power: 22000 },
  });
  const site = {
    publish: true,
    country_code: "GB",
    party_id: "SSM",
    postal_code: "EH4 3DR",
    coordinates: { longitude: -3.2, latitude: 55.95 },
    evses: [evse("SEC1*1"), { ...evse("SEC1*2"), status: "SUSPENDEDEV" }],
  };
  const points = new NetworkPoints("evolt");
  ukPage(
    points,
    "evolt",
    JSON.stringify({
      status_code: 1000,
      data: [
        site,
        { ...site, postal_code: "IM1 3PZ" },
        { ...site, name: "Car Park - RESTRICTED ACCESS" },
        {
          ...site,
          coordinates: { longitude: -3.3, latitude: 55.95 },
          evses: [{ ...evse("SEC2*1"), last_updated: "2026-12-24T00:00:00Z" }],
        },
      ],
    }),
    now,
  );
  const sites = points.finish(now);
  expect(sites.pointCount).toBe(3);
  expect(JSON.parse(sites.json(0)).connectors).toMatchObject([
    { total: 2, available: 1, powerKw: 22 },
  ]);
  expect(JSON.parse(sites.json(1))).not.toHaveProperty("updated");
});

it("char.gy's WORKING says nothing about occupancy and a short page is an outage", async () => {
  const store = new ChargingStore("test");
  const body = {
    status_code: 1000,
    data: [
      {
        publish: true,
        party_id: "CGY",
        country_code: "GB",
        postal_code: "N15 6BT",
        coordinates: { longitude: -0.06, latitude: 51.57 },
        evses: [
          {
            uid: "a",
            evse_id: "GB*CGY*E*001",
            status: "WORKING",
            last_updated: time,
            connectors: [
              {
                standard: "IEC_62196_T2",
                power_type: "AC_1_PHASE",
                max_voltage: 230,
                max_amperage: 22,
              },
            ],
          },
        ],
      },
    ],
  };
  let total = 1;
  const feed = new RegionalFeed(
    "chargyuk",
    store,
    () => ["gb"],
    "test",
    undefined,
    async () => Response.json(body, { headers: { "x-total-count": String(total) } }),
  );
  await feed.poll();
  total = 51;
  await expect(feed.poll()).rejects.toThrow("incomplete");
  expect(store.inBbox(-1, 51, 0, 52).locations[0]?.connectors).toEqual([
    { plug: "type2", powerKw: 5.1, dc: false, total: 1 },
  ]);
});

it("INDIGO counts cars, keeps close car parks separate and defers to matching Eco-Movement sites", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const store = new ChargingStore("test");
  const connector = `<egi:connector><egi:connectorType>iec62196T2</egi:connectorType>
    <egi:chargingMode>mode3AC3p</egi:chargingMode><egi:maxPowerAtSocket>22000</egi:maxPowerAtSocket></egi:connector>`;
  const site = (n: number) => `<egi:energyInfrastructureSite id="INDIGO-P${n}">
    <fac:operatingHours xsi:type="fac:OpenAllHours"/>
    <fac:locationReference>
      <loc:pointByCoordinates><loc:pointCoordinates><loc:latitude>50.85</loc:latitude>
        <loc:longitude>${4.35 + n / 10000}</loc:longitude></loc:pointCoordinates></loc:pointByCoordinates>
      <loc:_pointLocationExtension><locx:facilityLocation><locx:address>
        <locx:countryCode>BE</locx:countryCode><locx:city>Brussels</locx:city>
      </locx:address></locx:facilityLocation></loc:_pointLocationExtension>
    </fac:locationReference>
    <egi:energyInfrastructureStation><egi:numberOfRefillPoints>1</egi:numberOfRefillPoints>
      <egi:refillPoint xsi:type="egi:ElectricChargingPoint"><fac:externalIdentifier>BEPKGE${n}</fac:externalIdentifier>
        ${connector}${connector}</egi:refillPoint>
    </egi:energyInfrastructureStation></egi:energyInfrastructureSite>`;
  let xml = `<d2:payload xsi:type="egi:EnergyInfrastructureTablePublication">
    <com:publicationTime>${time}</com:publicationTime>
    <com:publicationCreator><com:country>BE</com:country><com:nationalIdentifier>INDIGO Group</com:nationalIdentifier></com:publicationCreator>
    <egi:energyInfrastructureTable>${site(1)}${site(2)}${site(3).replace("OpenAllHours", "ByAppointment")}</egi:energyInfrastructureTable></d2:payload>`;
  const feed = new RegionalFeed(
    "indigo",
    store,
    () => ["be"],
    "test",
    undefined,
    async () => new Response(xml),
  );
  await feed.poll();
  const sites = (...ids: string[]) =>
    store.inBbox(4.3, 50.8, 4.4, 50.9, 500, 0, new Set(ids)).locations;
  const inventory = sites("indigo");
  expect(inventory).toHaveLength(2);
  expect(inventory[0]?.connectors).toEqual([{ ...plug, total: 1 }]);
  expect(inventory[0]).not.toHaveProperty("updated");
  const eco = parseEcoMovement({
    aegiEnergyInfrastructureTablePublication: {
      energyInfrastructureTable: [
        {
          energyInfrastructureSite: [
            {
              idG: "eco",
              entrance: [
                {
                  locAreaLocation: {
                    coordinatesForDisplay: { latitude: 50.85, longitude: 4.3498 },
                  },
                },
              ],
              energyInfrastructureStation: [
                {
                  refillPoint: [
                    {
                      aegiElectricChargingPoint: {
                        connector: [
                          {
                            connectorType: { value: "iec62196T2" },
                            maxPowerAtSocket: 22000,
                            externalIdentifier: [
                              {
                                identifier: "BE*PKG*E1",
                                typeOfIdentifier: { extendedValueG: "evseId" },
                              },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });
  store.set("ecomovement", eco);
  expect(sites("ecomovement")[0]).not.toHaveProperty("evseIds");
  expect(
    sites("indigo", "ecomovement")
      .map((l) => l.source)
      .sort(),
  ).toEqual(["ecomovement", "indigo"]);
  expect(sites("ecomovement")).toHaveLength(1);
  xml = xml.replace(time, "2025-01-01T00:00:00Z");
  await expect(feed.poll()).rejects.toThrow("stale");
  expect(sites("indigo")).toEqual(inventory);
});
