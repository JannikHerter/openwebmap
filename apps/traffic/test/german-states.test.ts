import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closureInText, parseBrandenburg } from "../src/sources/brandenburg.ts";
import { parseSaxony, saxonTime } from "../src/sources/saxony.ts";
import {
  closedLanes,
  createSchleswigHolsteinSource,
  parseSchleswigHolstein,
  sitePeriod,
} from "../src/sources/schleswig-holstein.ts";
import { closedWithin, type Site, SiteFile, siteItems, verifyAlive } from "../src/sources/sites.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));
const NOW = Date.parse("2026-12-25T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** What the router does with each record: "hard", "soft", "later" (once in force) or "shown". */
function effects(
  source: "saxony" | "brandenburg" | "schleswig-holstein",
  sites: Site[],
  now = NOW,
) {
  return Object.fromEntries(
    siteItems(source, sites, now).map((i) => [
      i.event.id.slice(source.length + 1),
      i.closure ?? (i.event.routable ? "later" : "shown"),
    ]),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Saxony", () => {
  const sites = parseSaxony(fixture("saxony.geojson"));

  it("closes only full closures whose text doesn't say otherwise", () => {
    expect(effects("saxony", sites)).toEqual({
      "5243302026B01210": "hard",
      "5213602025B00031": "hard",
      LRASSOE2025B00730: "hard",
      // five pieces: four are the mouths of the side roads, 12 to 14 m
      "7292602026B00493": "hard",
      // starts in January
      "5243302026B01399": "later",
      // in three phases
      "7302302026B00045": "soft",
      // closed until October, one lane since
      LRAL2026B00568: "shown",
      "LRAL2026B00568~2": "shown",
      // one direction stays open
      LRASSOE2026B00821: "shown",
      // lorries, one lane, one direction (which?)
      "72926026/10/001": "shown",
      "5243302026B00340-LSA": "shown",
      "LEIPZIG23/10/038": "shown",
    });
  });

  it("ends a closure with the dates in its text", () => {
    const { features } = JSON.parse(fixture("saxony.geojson").toString());
    const real = features.find(
      (f: { properties: { ID: string } }) => f.properties.ID === "5243302026B01210",
    );
    const saying = (Bemerkung: string) => {
      const properties = { ...real.properties, Bemerkung };
      const body = Buffer.from(JSON.stringify({ features: [{ ...real, properties }] }));
      return effects("saxony", parseSaxony(body))["5243302026B01210"];
    };
    expect(saying("Vollsperrung vom 03.11.26 bis 08.01.27")).toBe("hard");
    expect(saying("Vollsperrung vom 03.11.26 bis 23.11.26")).toBe("shown");
    expect(saying("Vollsperrung vom 11.01. bis 23.01.2027")).toBe("later");
    // two periods, open between them
    expect(saying("Vollsperrung vom 03.11.26 bis 10.11.26 und vom 01.02.27 bis 10.02.27")).toBe(
      "later",
    );
    expect(saying("Vollsperrung vom 03.11.26 bis 10.11.26 und vom 21.12.26 bis 10.02.27")).toBe(
      "hard",
    );
    // a penalty at most where the dates aren't understood
    for (const text of [
      "Vollsperrung vom 05.01. bis 09.01.",
      "ab Mitte Januar 2027",
      "am 12.01.2027",
      "bis 10.01.2027",
      "Vorarbeiten vom 01.12.2026 bis 31.12.2026, danach Vollsperrung",
      "Baupause vom 21.12.2026 bis 03.01.2027",
      "Straße offen vom 21.12.2026 bis 03.01.2027",
      "Außer vom 21.12.2026 bis 03.01.2027",
      "keine Sperrung vom 21.12.2026 bis 03.01.2027",
      "Unterbrechung vom 21.12.2026 bis 03.01.2027",
      "Arbeiten ruhen vom 21.12.2026 bis 03.01.2027",
      "nach Dreikönig",
      "7-16 h",
      "Arbeiten abgeschlossen",
    ])
      expect([text, saying(text)]).toEqual([text, "soft"]);
    // the closure's own clause counts, not what stands beside it
    const works = "Vorarbeiten vom 01.12.2026 bis 31.12.2026";
    expect(saying(`${works}, Vollsperrung vom 05.01.2027 bis 09.01.2027`)).toBe("shown");
    // (the works' period is the record's own: nothing in doubt)
    expect(saying("Ausbau vom 03.11.26 bis 28.02.27, Vollsperrung vom 01.02.27 bis 10.02.27")).toBe(
      "later",
    );
    const more = "vom 11.12.2026 bis 31.01.2027 Restarbeiten";
    expect(saying(`Vollsperrung vom 01.12.2026 bis 10.12.2026, ${more}`)).toBe("shown");
    // other works' dates, a part of the road's, another street's
    const [now, next] = ["01.12.2026 bis 31.12.2026", "05.01.2027 bis 09.01.2027"];
    for (const text of [
      `Vorarbeiten\n${now}\nVollsperrung\n${next}`,
      `Sperrung der Bushaltestelle ${now}, Vollsperrung ${next}`,
      `Vollsperrung der Talstraße ${now}. Vollsperrung der Bauernhofstraße ${next}`,
      `Talstraße\nVollsperrung ${now}\nBauernhofstraße\nVollsperrung ${next}`,
      `Vollsperrung\n${next}\n${now}\nNebenarbeiten`,
      "Fahrbahn nicht gesperrt",
      "Vollsperrung nur Di und Do",
      "VOLLSPERRUNG AB ENDE 2026",
    ])
      expect([text, saying(text)]).not.toEqual([text, "hard"]);
    // the record's own end comes first
    expect(saying("vstl. bis: 30.06.2027")).toBe("hard");
  });

  it("knows which street or road each closure is on", () => {
    const at = (id: string) => {
      const { road, street, roadLetter } = sites.find((s) => s.id === id) as Site;
      return { road, street, roadLetter };
    };
    expect(at("5243302026B01210")).toMatchObject({
      street: "Ulmenweg, Zwickau, zwischen Haus-Nr. 28 und 42",
    });
    expect(sites.filter((s) => s.roadLetter).every((s) => !s.road)).toBe(true);
  });

  it("leaves out motorways and parking bans", () => {
    const ids = sites.map((s) => s.id);
    expect(ids).not.toContain("AdBNLOBAB_000011");
    expect(ids).not.toContain("LEIPZIG26/03/029");
  });

  it("gives the event the road, the texts and the times", () => {
    const [item] = siteItems(
      "saxony",
      sites.filter((s) => s.id === "5243302026B01210"),
      NOW,
    );
    expect(item?.event).toMatchObject({
      id: "saxony:5243302026B01210",
      kind: "closure",
      measure: "roadClosed",
      active: true,
      blocking: true,
      routable: true,
      startsAt: "2026-11-02T23:00:00.000Z",
      // "28.02.2027" to its end
      endsAt: "2027-02-28T23:00:00.000Z",
      description: [
        "Ulmenweg, Zwickau",
        "zwischen Haus-Nr. 28 und 42",
        "Vollsperrung",
        "Kanalauswechselung",
      ],
    });
    // on the Ulmenweg (OpenStreetMap), from ETRS89 / UTM 33N
    const [lon, lat] = (item?.lines[0] ?? [])[0] ?? [];
    expect(lon).toBeCloseTo(12.44123, 4);
    expect(lat).toBeCloseTo(50.72893, 4);
  });

  it("reads local days and hours", () => {
    expect(iso(saxonTime("22.06.2026"))).toBe("2026-06-21T22:00:00.000Z");
    expect(iso(saxonTime("04.05.2026  06 Uhr"))).toBe("2026-05-04T04:00:00.000Z");
    expect(iso(saxonTime("31.12.2026", true))).toBe("2026-12-31T23:00:00.000Z");
    expect(iso(saxonTime("31.12.2026  12 Uhr", true))).toBe("2026-12-31T11:00:00.000Z");
    expect(saxonTime("demnächst")).toBeNaN();
  });
});

describe("Brandenburg", () => {
  const sites = parseBrandenburg(fixture("brandenburg.json"));

  it("closes a section only when its status and its text both do", () => {
    expect(effects("brandenburg", sites)).toEqual({
      // two records, one per direction: one closure
      "267308726_1": "hard",
      "LS/221-F/25/157_7": "hard",
      "LS/221-F/26/011_5": "hard",
      // from 13 January
      // (closed from 13 January, but the text has the dates of works further along, too)
      "LS/223-P/26/091_2": "shown",
      // the L70: one record says closed, the other open to cars since November
      "LS/222-W/26/094_1": "shown",
      "LS/222-W/26/095_1": "shown",
      // the closed phase ended on 18 December
      "LS/221-F/25/033_19": "shown",
      // only a side street of the L793
      "257230601_1": "shown",
      // one carriageway led over the other
      "257110892_10": "shown",
      // "VOLLSPERRUNG" in September, lanes open
      "LS/221-E/23/033_5": "shown",
    });
  });

  it("ends a closure when the text does, not with the works", () => {
    const [item] = siteItems(
      "brandenburg",
      sites.filter((s) => s.id === "LS/221-F/25/157_7"),
      NOW,
    );
    expect(item?.event).toMatchObject({ road: "L30", endsAt: "2026-12-31T23:00:00.000Z" });
    expect(item?.oneWay).toBeUndefined();
  });

  it("closes one direction when only that one is given", () => {
    const { features } = JSON.parse(fixture("brandenburg.json").toString());
    const one = { features: features.slice(0, 1) };
    expect(parseBrandenburg(Buffer.from(JSON.stringify(one)))[0]).toMatchObject({
      closes: "hard",
      oneWay: true,
    });
  });

  it("finds the closed road in the text", () => {
    const range = "vom 27.07.2026 bis 31.05.2027.";
    expect(closureInText(`VOLLSPERRUNG auf der L 30, Bernauer Straße\n${range}`, "L30")).toEqual({
      dates: {
        periods: [
          { start: Date.parse("2026-07-26T22:00:00Z"), end: Date.parse("2027-05-31T22:00:00Z") },
        ],
        unsure: false,
      },
      closes: "hard",
    });
    for (const text of [
      `VOLLSPERRUNG auf der Dorfstraße, Abzweig von der L863\n${range}`,
      `VOLLSPERRUNG der kommunalen Straße "Am Birkengrund", Abzweig von der L863 ${range}`,
      `VOLLSPERRUNG auf der B1\n${range}\nUmleitung:\nL863 > L204`,
      `Halbseitige Sperrung auf der L863 ${range}`,
    ])
      expect(closureInText(text, "L863")).toBeUndefined();
  });

  describe("with a sentence more in a real record (the L30, hard as it is)", () => {
    const { features } = JSON.parse(fixture("brandenburg.json").toString());
    const real = features.find((f: { properties: { ID: string } }) =>
      f.properties.ID.startsWith("LS/221-F/25/157_7"),
    );
    /** What the closure becomes when its text is changed. */
    const changed = (change: (text: string) => string) => {
      const properties = {
        ...real.properties,
        Verkehrsinformation: change(real.properties.Verkehrsinformation),
      };
      const body = Buffer.from(JSON.stringify({ features: [{ ...real, properties }] }));
      return Object.values(effects("brandenburg", parseBrandenburg(body)))[0];
    };
    const range = "vom 13.07.2026  bis 31.12.2026";

    it("reads the closure's own paragraph", () => {
      expect(changed((t) => t)).toBe("hard");
      for (const [said, effect] of [
        ["Nur nachts von 20 bis 5 Uhr.", "shown"],
        ["Anlieger frei.", "soft"],
        ["seit dem 18.12.2026 wieder frei", "shown"],
        ["halbseitige Sperrung mit Baustellenampel", "shown"],
      ] as const)
        expect([said, changed((t) => t.replace(range, `${range}\n${said}`))]).toEqual([
          said,
          effect,
        ]);
    });

    it("trusts it less when it is taken back further down", () => {
      for (const said of [
        "Nur nachts von 20 bis 5 Uhr.",
        "Anlieger frei.",
        "seit dem 18.12.2026 wieder frei",
      ])
        expect([said, changed((t) => `${t}\n\n${said}`)]).toEqual([said, "soft"]);
      // … but not for the junction at its end, or for pedestrians
      for (const said of [
        "Um den Knotenpunkt B1/B102 besteht zudem eine halbseitige Sperrung.",
        "Ab dem 04.06.2026 ist die Brücke für den Fußgängerverkehr freigegeben.",
      ])
        expect([said, changed((t) => `${t}\n\n${said}`)]).toEqual([said, "hard"]);
    });

    it("closes hard only between dates it can read", () => {
      const dated = (dates: string) => changed((t) => t.replace(range, dates));
      expect(dated("vom 14.12. bis 28.12.2026")).toBe("hard");
      expect(dated("vom 14.12. bis 16.12.2026")).toBe("shown");
      expect(dated("ab dem 14.12.2026")).toBe("soft");
      expect(dated("ab dem 11.01.2027")).toBe("shown");
      expect(dated("bis zum 10.12.2026")).toBe("shown");
      expect(dated("bis zum 10.01.2027")).toBe("soft");
      expect(dated("bis Ende Januar")).toBe("soft");
      expect(dated("vom 13.07.2026 bis 20.07.2026 und vom 01.02.2027 bis 10.02.2027")).toBe(
        "later",
      );
    });

    it("goes by the dates above only when the closure's paragraph has none", () => {
      const above = (dates: string) =>
        changed((t) =>
          t.replace(/^/, "Straßenbau vom 10.03.2026 bis 30.06.2027\n\n").replace(range, dates),
        );
      expect(above("vom 01.02.2027 bis 10.02.2027")).toBe("shown");
      // (two periods, of which one is the closure's: a penalty)
      expect(above("vom 01.12.2026 bis 10.02.2027")).toBe("soft");
      expect(above("")).toBe("soft");
      // … and doubts them when there are more further down
      expect(changed((t) => t.replace(range, `${range}\n\nab dem 04.01.2027`))).toBe("soft");
    });

    it("doubts the dates when something else in the text is about time", () => {
      const text = (before: string, after: string) =>
        changed(
          (t) => `${before}VOLLSPERRUNG auf der L30${after}${t.slice(t.indexOf("\n\nUmleitung"))}`,
        );
      expect(text("Gesamtzeitraum der Maßnahme: 25.03.2025 bis 31.07.2027.\n", "")).toBe("hard");
      expect(text("", "")).toBe("hard");
      for (const [before, after] of [
        ["> ", "\n> 05.01.2027 bis 09.01.2027"],
        ["> ", "\n> Baupause vom 21.12.2026 bis 03.01.2027"],
        ["Halbseitige Sperrung bis Jahresende, ab Januar\n", ""],
        ["Gesamtdauer der Vollsperrung: 05.01.2027 bis 09.01.2027\n", ""],
        ["", "\n\nUmleitung ab 05.01.2027: L31"],
      ] as const)
        expect([before, after, text(before, after)]).toEqual([before, after, "soft"]);
    });
  });

  it("doubts a closure along which the same road is open", () => {
    const line = (...at: number[]) => ({
      type: "LineString",
      coordinates: at.map((x) => [13 + x / 1000, 52.5]),
    });
    const record = (ID: string, status: string, geometry: object, more: object = {}) => ({
      properties: {
        ID,
        Straßenummner: "L96",
        Baustellen_Beginn: "2025-05-16",
        Baustellen_Ende: "2027-07-31",
        Verkehrsinformation: "Straßenbau\n\nVOLLSPERRUNG auf der L96, OD Milow",
        Status_Fahrstreifen: status,
        Zeitstempel: "2026-06-08",
        ...more,
      },
      geometry,
    });
    const shut = record("a", "Fahrstreifen gesperrt", line(0, 4, 8, 12));
    const withOpen = (geometry: object, more: object = {}) => {
      const open = record("b", "Fahrstreifen offen in positive Richtung", geometry, more);
      const body = Buffer.from(JSON.stringify({ features: [shut, open] }));
      return effects("brandenburg", parseBrandenburg(body)).a;
    };
    expect(withOpen(line(5, 7))).toBe("soft");
    expect(withOpen(line(-9, 20))).toBe("soft");
    // the next section, another road, over
    expect(withOpen(line(12, 16))).toBe("hard");
    expect(withOpen(line(5, 7), { Straßenummner: "L97" })).toBe("hard");
    expect(withOpen(line(5, 7), { Baustellen_Ende: "2025-04-30" })).toBe("hard");
  });
});

describe("Schleswig-Holstein", () => {
  const sites = parseSchleswigHolstein(fixture("schleswig-holstein.json"));

  it("closes a road only when the lanes are closed and the text agrees", () => {
    const found = effects("schleswig-holstein", sites);
    expect(found).toMatchObject({
      "59": "hard",
      "61": "hard",
      // "Anlieger frei", a moving site, open to farmers
      "3": "soft",
      "123": "soft",
      "473": "soft",
      // cycle path works, a closed footpath, "Sonstiges" on the B76's detour
      "22": "shown",
      "122": "shown",
      "79": "shown",
    });
    // 13 m of the street that the closed one leaves
    expect(found).not.toHaveProperty("60");
    // not current for the publisher
    expect(sites.map((s) => s.id)).toHaveLength(11);
  });

  it("closes the line's direction where only one carriageway is given", () => {
    const [item] = siteItems(
      "schleswig-holstein",
      sites.filter((s) => s.id === "3"),
      NOW,
    );
    expect(item).toMatchObject({ oneWay: true, closure: "soft", event: { road: "L106" } });
  });

  it("reads which lanes are closed", () => {
    expect(closedLanes("x2x")).toBe("both");
    expect(closedLanes("GFLx2xRFG")).toBe("both");
    expect(closedLanes("xlxx2xxrx")).toBe("both");
    expect(closedLanes("2x")).toBe("line");
    expect(closedLanes("xx2")).toBe("back");
    for (const open of ["u2o", "H2H", "x2o", "w", "2", "", null])
      expect(closedLanes(open)).toBeUndefined();
  });

  it("closes a day site at its hours, with a penalty at most", () => {
    const at = (now: string) =>
      effects(
        "schleswig-holstein",
        sites.filter((s) => s.id === "312"),
        Date.parse(now),
      )["312"];
    // Monday to Friday, 8:00-17:00
    expect(at("2026-12-28T07:30:00Z")).toBe("soft");
    expect(at("2026-12-28T06:30:00Z")).toBe("shown");
    expect(at("2026-12-28T16:30:00Z")).toBe("shown");
    expect(at("2026-12-27T11:00:00Z")).toBe("shown");
  });

  it("reads both forms of the period", () => {
    expect(sitePeriod("2026-10-12 23:00:00 bis 2026-12-31 22:59:00")).toEqual({
      start: Date.parse("2026-10-12T23:00:00Z"),
      end: Date.parse("2026-12-31T22:59:00Z"),
    });
    const days = sitePeriod("21.12.26-11.02.27: Mo,Di: 8:00-17:00; 24.12. 8:00-14:00");
    expect(days).toMatchObject({
      start: Date.parse("2026-12-20T23:00:00Z"),
      end: Date.parse("2027-02-11T23:00:00Z"),
    });
    expect(sitePeriod("nach Absprache")).toBeUndefined();
  });

  it("polls the service", async () => {
    const urls = stubFetch(() => new Response(fixture("schleswig-holstein.json")));
    const { ctx } = pollContext("2026-12-25T12:00:00Z");
    const snapshot = await createSchleswigHolsteinSource().poll(ctx);
    expect(urls).toHaveLength(1);
    expect(snapshot.itemCount).toBeGreaterThan(8);
    // for `/v1/sources`: the newest change in the file, not the time of the poll
    expect(iso(snapshot.dataAt as number)).toMatch(/^2026-12-/);
  });
});

describe("Schleswig-Holstein's texts", () => {
  it("only penalizes a closure whose dates aren't understood", () => {
    const { features } = JSON.parse(fixture("schleswig-holstein.json").toString());
    const real = features.find(
      (f: { properties: { OBJECTID: number } }) => f.properties.OBJECTID === 59,
    );
    const saying = (more: string) => {
      const text = `${real.properties.Hinweise_zur_Verkehrsführung}. ${more}`;
      const properties = { ...real.properties, Hinweise_zur_Verkehrsführung: text };
      const body = Buffer.from(JSON.stringify({ features: [{ ...real, properties }] }));
      return effects("schleswig-holstein", parseSchleswigHolstein(body))["59"];
    };
    expect(saying("")).toBe("hard");
    expect(saying("Vollsperrung am 12.01.2027")).toBe("soft");
    expect(saying("Vollsperrung ab Mitte Januar 2027")).toBe("soft");
  });
});

describe("sites", () => {
  const site: Site = {
    id: "a",
    title: "Road closed",
    kind: "closure",
    description: ["Hauptstraße"],
    closes: "hard",
    line: [
      [13, 51],
      [13.002, 51],
    ],
    start: Date.parse("2026-11-01T00:00:00Z"),
    end: Date.parse("2027-11-01T00:00:00Z"),
    changed: Date.parse("2026-11-01T00:00:00Z"),
  };
  const long: Site["line"] = [
    [13, 51],
    [13.03, 51],
  ];

  it("only penalizes what may be over or can't be closed all along", () => {
    const [closing] = siteItems("saxony", [site], NOW);
    expect(closing?.closure).toBe("hard");
    const soft = (change: Partial<Site>) =>
      siteItems("saxony", [{ ...site, ...change }], NOW)[0]?.closure;
    expect(soft({ changed: Date.parse("2025-12-01T00:00:00Z") })).toBe("soft");
    expect(soft({ line: long, description: ["Verlegung Trinkwasserleitung"] })).toBe("soft");
    expect(soft({ line: long, description: ["Deckenerneuerung", "Umleitung: B 2"] })).toBe("hard");
  });

  it("closes in each of its periods, and shows the works to their end", () => {
    const day = (text: string) => Date.parse(`${text}T00:00:00Z`);
    const periods = [
      { start: day("2026-11-10"), end: day("2026-11-20") },
      { start: day("2027-02-01"), end: day("2027-02-10") },
    ];
    const within = closedWithin(site, { periods, unsure: false });
    const at = (now: string) => {
      const item = siteItems("saxony", [within], day(now))[0];
      const { startsAt, endsAt, kind, active } = item?.event ?? {};
      return [item?.closure, kind, active, startsAt?.slice(0, 10), endsAt?.slice(0, 10)];
    };
    expect(at("2026-11-15")).toEqual(["hard", "closure", true, "2026-11-10", "2026-11-20"]);
    expect(at("2026-12-25")).toEqual([undefined, "closure", false, "2027-02-01", "2027-02-10"]);
    expect(at("2027-02-05")).toEqual(["hard", "closure", true, "2027-02-01", "2027-02-10"]);
    expect(at("2027-03-01")).toEqual([undefined, "roadworks", true, "2027-02-10", "2027-11-01"]);
  });

  it("drops what is over and joins the two directions of one closure", () => {
    expect(siteItems("saxony", [{ ...site, end: NOW }], NOW)).toEqual([]);
    const back = { ...site, line: site.line.toReversed() };
    expect(siteItems("saxony", [site, back], NOW)).toHaveLength(1);
    expect(
      siteItems(
        "saxony",
        [
          { ...site, oneWay: true },
          { ...back, oneWay: true },
        ],
        NOW,
      ).map((i) => i.event.id),
    ).toEqual(["saxony:a", "saxony:a~2"]);
  });

  it("notices a feed that has stopped", () => {
    expect(() => verifyAlive([site], site.changed + 20 * 86_400_000)).not.toThrow();
    expect(() => verifyAlive([site], site.changed + 22 * 86_400_000)).toThrow("nothing new");
    expect(() => verifyAlive([], NOW)).toThrow("no dated records");
    // a date in the future is a typo: it must not keep a stopped file alive
    const typo = { ...site, changed: Date.parse("2099-01-01T00:00:00Z") };
    expect(() => verifyAlive([typo], NOW)).toThrow("no dated records");
    expect(() => verifyAlive([site, typo], site.changed + 22 * 86_400_000)).toThrow("nothing new");
    expect(verifyAlive([site, typo], NOW - 40 * 86_400_000)).toBe(site.changed);
    expect(() => verifyAlive([site], site.changed + 8 * 86_400_000, 7 * 86_400_000)).toThrow();
  });

  it("stops reading a file that is far too big", async () => {
    let read = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        read++;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    vi.stubGlobal("fetch", async () => new Response(endless));
    const file = new SiteFile("https://example.org/", () => []);
    await expect(file.read("test")).rejects.toThrow("more than");
    expect(read).toBeLessThan(30);
  });

  it("asks for a file again only when it has changed", async () => {
    const sent: Array<string | null> = [];
    let answer = new Response("one", { headers: { etag: '"1"' } });
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("if-none-match"));
      return answer;
    });
    const read: string[] = [];
    const file = new SiteFile("https://example.org/", (body) => {
      read.push(body.toString());
      return body.toString();
    });
    expect(await file.read("test")).toBe("one");
    answer = new Response(null, { status: 304 });
    expect(await file.read("test")).toBe("one");
    answer = new Response("weg", { status: 503 });
    await expect(file.read("test")).rejects.toThrow("HTTP 503");
    expect(sent).toEqual([null, '"1"', '"1"']);
    expect(read).toEqual(["one"]);
  });
});
