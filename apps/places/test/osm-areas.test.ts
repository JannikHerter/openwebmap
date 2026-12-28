import { readFileSync } from "node:fs";
import { join } from "node:path";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { describe, expect, it, vi } from "vitest";
import { WarningStore } from "../src/weather/dwd.ts";
import { listNames, MeteoAlarm, parseCap } from "../src/weather/meteoalarm.ts";
import {
  AREA_PRECISION,
  AREA_RULES,
  byType,
  foldName,
  isCoast,
  loadOsmAreas,
  OsmAreas,
} from "../src/weather/osm-areas.ts";
import { inShape, shapeOf } from "../src/weather/shapes.ts";

type At = [lon: number, lat: number];
const osm = loadOsmAreas();
const holds = (ids: string[], areaDesc: string, at: At) =>
  osm.place(ids, areaDesc).shapes.some((shape) => inShape(at, shape));

const CAP = readFileSync(join(import.meta.dirname, "fixtures/meteoalarm-cap.xml"), "utf8");
const geocode = (id: string) => {
  const [type, value] = id.split(":");
  return `<geocode><valueName>${type}</valueName><value>${value}</value></geocode>`;
};
/** The fixture's warning for these areas, each a name and its codes instead of the polygon. */
const capFor = (...areas: [areaDesc: string, ...ids: string[]][]) =>
  CAP.replace(
    /<area>[\s\S]*?<\/area>/g,
    areas
      .map(([d, ...ids]) => `<area><areaDesc>${d}</areaDesc>${ids.map(geocode).join("")}</area>`)
      .join(""),
  );
const entry = (id: string, code: string, name = "") =>
  `<entry>${geocode(code)}<areaDesc>${name}</areaDesc><expires>2026-12-22T07:00:00Z</expires><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-poland/${id}"/></entry>`;
const POZNAN: [string, string] = ["powiat poznański", "EMMA_ID:PL3021"];
const SWARZEDZ: At = [17.08, 52.41];
const DURING = Date.parse("2026-12-21T23:00:00Z");
const ENDS = Date.parse("2026-12-22T05:00:00Z");

describe("OSM's outlines for area codes", () => {
  it("places what the services warn for, by number or by name", () => {
    // (codes and names as in warnings of December 2026)
    const areas: [ids: string[], areaDesc: string, inside: At, outside: At][] = [
      [["EMMA_ID:CY001"], "Cyprus", [33.36, 35.17], [33.6, 34.8]],
      [["EMMA_ID:GR016"], "Κρήτη", [25.13, 35.33], [25.13, 35.6]],
      [["EMMA_ID:RS003"], "Beograd", [20.44, 44.81], [19.9, 44.81]],
      [["EMMA_ID:PT003"], "Açores - Grupo Oriental", [-25.48, 37.78], [-25.4, 37.25]],
      [["EMMA_ID:PT002"], "Açores - Grupo Central", [-27.2, 38.72], [-25.48, 37.78]],
      [["NUTS2:BE21"], "Antwerpen", [4.4, 51.21], [4.35, 50.85]],
      // around the city of Poznań, which is a district of its own
      [["EMMA_ID:PL3021"], "województwo wielkopolskie powiat poznański", SWARZEDZ, [16.93, 52.41]],
      [["EMMA_ID:PL3064"], "Wielkopolskie Province Poznań County", [16.93, 52.41], SWARZEDZ],
      // Lyon is in it
      [["NUTS3:FR716"], "Rhône", [4.84, 45.76], [5.72, 45.19]],
      [["EMMA_ID:IT005"], "Piemonte", [7.68, 45.07], [9.19, 45.46]],
      [["NUTS2:HU31"], "Észak-Magyarország", [20.78, 48.1], [19.04, 47.5]],
      // Budapest and the county around it: the code is from before they became two regions
      [["NUTS2:HU10"], "Közép-Magyarország", [19.04, 47.5], [20.78, 48.1]],
      [["NUTS2:HU10"], "Central Hungary", [19.8, 47.17], [18.41, 47.19]],
      // (Cegléd is in the county)
      [["NUTS2:HU11"], "Budapest", [19.04, 47.5], [19.8, 47.17]],
    ];
    for (const [ids, areaDesc, inside, outside] of areas) {
      expect(holds(ids, areaDesc, inside), areaDesc).toBe(true);
      expect(holds(ids, areaDesc, outside), areaDesc).toBe(false);
    }
  });

  it("uses explicit FIPS codes for grouped counties and distinguishes Irish sea areas", () => {
    const grouped = ["EI10", "EI14", "EI20", "EI25", "EI06", "EI24"].map((c) => `FIPS:${c}`);
    expect(osm.place(grouped, "Connacht, Donegal").shapes).toHaveLength(6);
    expect(holds(grouped, "Connacht, Donegal", [-9.05, 53.27])).toBe(true);
    expect(holds(grouped, "Connacht, Donegal", [-6.26, 53.35])).toBe(false);
    expect(
      isCoast(
        ["EMMA_ID:EI822", "EMMA_ID:EI806"],
        "From Erris Head to Bloody Foreland to Belfast Lough",
      ),
    ).toBe(true);
    expect(isCoast(["EMMA_ID:EI822", "EMMA_ID:EI010"], "Galway")).toBe(false);
  });

  it("leaves out what it can't confirm", () => {
    const missing: [string[], string][] = [
      [["EMMA_ID:PT002"], "Açores - Grupo Oriental"],
      [["EMMA_ID:RS007"], "Belgrade"],
      [["EMMA_ID:CY002"], "Cyprus"],
      [["EMMA_ID:BE004"], "Brabant"],
      // sea and coast
      [["EMMA_ID:HR802"], "Rijeka region"],
      // the number of one district and the name of another
      [["EMMA_ID:PL3021"], "powiat gnieźnieński"],
      [["EMMA_ID:PL9999"], "powiat poznański"],
      // a zone with a region's code
      [["EMMA_ID:IT005"], "Piemonte settentrionale"],
      [["EMMA_ID:PT009"], "Regiões Montanhosas"],
      // a service with its own zones
      [["EMMA_ID:ES1"], "Madrid"],
    ];
    for (const [ids, areaDesc] of missing)
      expect(osm.place(ids, areaDesc), areaDesc).toEqual({ shapes: [], missing: 1 });
    expect(osm.knows(["EMMA_ID:HR802"])).toBe(false);
    expect(osm.knows(["EMMA_ID:PL9999"])).toBe(false);
    expect(osm.knows(["EMMA_ID:PL3021"])).toBe(true);
  });

  it("counts several codes of one type as areas, and those of another type as the same ones", () => {
    const list = ["EMMA_ID:FI027", "EMMA_ID:FI001"];
    const two = osm.place(list, "Pohjois-Savo, Pohjois-Karjala");
    expect(two).toMatchObject({ missing: 0, shapes: { length: 2 } });
    expect(osm.place(list, "Pohjois-Savo, Suomenlahden itäosa")).toMatchObject({
      missing: 1,
      shapes: { length: 1 },
    });
    const alias = osm.place(["EMMA_ID:HR025", "NUTS3:HR034"], "Šibensko-kninska");
    expect(alias).toMatchObject({ missing: 0, shapes: { length: 1 } });
  });

  it("compares names without accents, case, hyphens and words like 'county'", () => {
    const fold = (name: string, country: string) =>
      foldName(name, AREA_RULES[country] as (typeof AREA_RULES)[string]);
    expect(fold("Emilia e Romagna", "it")).toBe(fold("Emilia-Romagna", "it"));
    expect(fold("Raionul Hîncești", "md")).toBe(fold("Hâncești", "md"));
    // (one letter of the alphabet or a letter and an accent)
    expect(fold("Župa".normalize("NFD"), "hr")).toBe(fold("Župa", "hr"));
  });

  it("covers a country without gaps or overlaps", () => {
    const file = JSON.parse(
      readFileSync(join(import.meta.dirname, "../src/weather/osm-areas.json"), "utf8"),
    ) as { areas: Record<string, [string, string, string][]> };
    expect(Object.keys(file.areas).sort()).toEqual(Object.keys(AREA_RULES).sort());
    const districts = (file.areas.pl ?? []).flatMap(
      ([code, , name]) => osm.place([`EMMA_ID:PL${code}`], name).shapes,
    );
    expect(districts).toHaveLength(380);
    for (let x = 17; x <= 22; x += 0.13)
      for (let y = 50.5; y <= 53; y += 0.13)
        expect(districts.filter((shape) => inShape([x, y], shape)).length, `${x} ${y}`).toBe(1);
  });
});

describe("areas that are the sea or the coast", () => {
  it.each([
    // (names from the feeds of 2026-12-26)
    ["PL803", "Western coastal zone"],
    ["PL801", "Strefa brzegowa - część wschodnia"],
    ["LV804", "Gulf of Riga West"],
    ["LV803", "Central Baltic East"],
    ["LV803", "Baltijas jūras centrālā daļa"],
    ["LV804", "Rīgas līča rietumu daļa"],
    ["FI802", "Selkämeren eteläosa, Merenkurkku, Suomenlahden itäosa, Ahvenanmeri"],
  ])("knows %s, %s", (code, name) => {
    expect(isCoast([`EMMA_ID:${code}`], name)).toBe(true);
  });

  it.each([
    // the code alone doesn't say it: these may be land
    ["ME802", "Adriatic coast region"],
    ["HR802", "Kvarner i Kvarneric region"],
    ["PL801", "Zatoka"],
    // nor does the name
    ["PL0811", "Western coastal zone"],
    ["LV011", "Gulf of Riga West"],
    // any name can follow "Costa - "
    ["ES852", "Costa - Litoral gaditano"],
    ["ES852", "Costa - Litoral gaditano, interior de Cádiz"],
    // one of several names isn't known
    ["FI802", "Selkämeren eteläosa, Lappi"],
    // a town, the town of Lahti, and more than the gulf
    ["FI802", "Merijärvi"],
    ["FI802", "Lahden itäosa"],
    ["LV804", "Gulf of Riga West, inland districts"],
    ["PL803", "Western coastal zone and Szczecin"],
  ])("isn't sure of %s, %s", (code, name) => {
    expect(isCoast([`EMMA_ID:${code}`], name)).toBe(false);
    expect(isCoast([], name)).toBe(false);
  });
});

describe("MeteoAlarm warnings with OSM's outlines", () => {
  it("places the warning and keeps the service's words for the area", () => {
    const { warnings, unplaced } = parseCap(capFor(POZNAN), "x", "IMGW-PIB", { osm });
    expect(warnings).toMatchObject([{ warning: { osmArea: "powiat poznański" } }]);
    expect(warnings[0]?.shapes).toEqual(osm.place([POZNAN[1]], POZNAN[0]).shapes);
    expect(warnings[0]?.coded).toBeUndefined();
    expect(unplaced).toEqual([]);
  });

  it("names all areas, and tells of the one it can't place", () => {
    const cap = capFor(POZNAN, ["Zatoka", "EMMA_ID:PL801"]);
    const { warnings, unplaced } = parseCap(cap, "x", undefined, { osm });
    expect(warnings).toMatchObject([{ warning: { osmArea: "powiat poznański, Zatoka" } }]);
    expect(unplaced).toEqual([ENDS]);
    expect(warnings[0]?.warning.areasMissing).toBe(true);
    const [whole] = parseCap(capFor(POZNAN), "x", undefined, { osm }).warnings;
    expect(whole?.warning.areasMissing).toBeUndefined();
  });

  it("tells of a missing area next to a polygon, and of OSM's outline without a name", () => {
    const polygon = "<area><areaDesc>A</areaDesc><polygon>54,18 54,19 55,19 54,18</polygon></area>";
    const cap = capFor(["Zatoka", "EMMA_ID:PL801"]).replaceAll("<area>", `${polygon}<area>`);
    const [drawn] = parseCap(cap, "x", undefined, { osm }).warnings;
    expect(drawn?.warning.areasMissing).toBe(true);
    expect(drawn?.warning.osmArea).toBeUndefined();
    const [unnamed] = parseCap(capFor(["", "NUTS3:BG411"]), "x", undefined, { osm }).warnings;
    expect(unnamed?.warning).toMatchObject({ osmArea: "" });
  });

  it("keeps an area once that a file repeats, by code or as a polygon", () => {
    const again = Array.from({ length: 500 }, () => POZNAN);
    const [coded] = parseCap(capFor(...again), "x", undefined, { osm }).warnings;
    expect(coded?.shapes).toHaveLength(1);
    const [area = ""] = /<area>[\s\S]*?<\/area>/.exec(CAP) ?? [];
    const repeated = CAP.replaceAll(area, area.repeat(500));
    expect(parseCap(repeated, "x", undefined).warnings[0]?.shapes).toHaveLength(1);
  });

  it("ends a long list of names after a whole one", () => {
    expect(listNames(["A", "B", "A"])).toBe("A, B");
    const long = listNames(Array.from({ length: 200 }, (_, i) => `Bezirk ${i}`));
    expect(long).toMatch(/^Bezirk 0, .*, Bezirk \d+, …$/);
    expect(long.length).toBeLessThanOrEqual(1003);
    expect(listNames(["x".repeat(2000)])).toBe(`${"x".repeat(1000)}…`);
  });

  it("doesn't look at a list of codes that is far too long", { timeout: 60_000 }, () => {
    const asked: number[] = [];
    const counting = Object.assign(Object.create(osm) as OsmAreas, {
      place: (ids: string[], name: string) => {
        asked.push(ids.length);
        return osm.place(ids, name);
      },
    });
    const ids = Array.from({ length: 60_000 }, (_, i) => `EMMA_ID:PL${i}`);
    const cap = capFor(POZNAN, ["Everything", ...ids]);
    const { warnings, unplaced } = parseCap(cap, "x", undefined, { osm: counting });
    expect(warnings).toHaveLength(1);
    expect(unplaced).toEqual([ENDS]);
    // (the fixture has the area in two languages)
    expect(new Set(asked)).toEqual(new Set([1]));
  });

  it("sorts codes by type without copying the list for each", () => {
    const set = vi.spyOn(Map.prototype, "set");
    const types = byType([
      ...Array.from({ length: 1_000 }, (_, i) => `EMMA_ID:PL${i}`),
      "NUTS3:PL418",
    ]);
    const stored = set.mock.calls.length;
    set.mockRestore();
    expect(types.map((list) => list.length)).toEqual([1_000, 1]);
    expect(stored).toBe(2);
  });

  it("prefers them to EUMETNET's; a warning with one of those stays coded", () => {
    const theirs = shapeOf([[Float32Array.from([9, 47, 10, 47, 10, 48, 9, 47])]]);
    const eumetnet = new Map([
      ["EMMA_ID:PL3021", theirs],
      ["EMMA_ID:PL801", theirs],
    ]);
    const [own] = parseCap(capFor(POZNAN), "x", undefined, { osm, eumetnet }).warnings;
    expect(own?.coded).toBeUndefined();
    expect(own?.shapes).not.toContain(theirs);
    const mixed = capFor(POZNAN, ["Zatoka", "EMMA_ID:PL801"]);
    const [both] = parseCap(mixed, "x", undefined, { osm, eumetnet }).warnings;
    expect(both?.coded).toBe(true);
    expect(both?.shapes).toContain(theirs);
  });

  it("draws them on the map; a gap stays only while an area is missing", async () => {
    const poll = async (...areas: [string, string][]) => {
      const files = Object.fromEntries(areas.map((area, i) => [`w${i}`, capFor(area)]));
      const feed = `<feed>${areas.map(([, code], i) => entry(`w${i}`, code)).join("")}</feed>`;
      const answer = (async (url: string) =>
        new Response(files[url.slice(url.lastIndexOf("/") + 1)] ?? feed)) as typeof fetch;
      const store = new MeteoAlarm(["pl"], "test", answer, osm);
      await store.poll(DURING);
      const all = new WarningStore("test", answer, [], { store, own: [], asked: [] });
      const { warnings, gaps } = all.onMap(["pl"], ["meteoalarm"], { now: DURING });
      // (the small states have no service at all)
      return { warnings, gaps: gaps.filter((gap) => gap.why !== "none") };
    };
    const placed = await poll(POZNAN);
    expect(placed.warnings).toHaveLength(1);
    expect(placed.gaps).toEqual([]);
    const part = await poll(POZNAN, ["Zatoka", "EMMA_ID:PL801"]);
    expect(part.warnings).toHaveLength(1);
    expect(part.gaps).toMatchObject([{ country: "pl", why: "areas" }]);
  });

  it("calls the coast by its name: the land's map is complete", async () => {
    const COAST: [string, string] = ["Western coastal zone", "EMMA_ID:PL803"];
    const POLL = 5 * 60_000;
    /** The gap of a client that knows `coast`, and of one that doesn't. */
    const gapsOf = async (...files: [string, string][][]) => {
      const feed = files.map((areas, i) =>
        areas.map(([name, code]) => entry(`w${i}`, code, name)).join(""),
      );
      let answer = `<feed>${feed.join("")}</feed>`;
      const impl = (async (url: string) => {
        const file = files[Number(/w(\d+)$/.exec(url)?.[1])];
        return new Response(file ? capFor(...file) : answer);
      }) as typeof fetch;
      const store = new MeteoAlarm(["pl"], "test", impl, osm);
      const all = new WarningStore("test", impl, [], { store, own: [], asked: [] });
      const why = async (now: number) => {
        await store.poll(now);
        return [true, false].map(
          (coast) =>
            all.onMap(["pl"], ["meteoalarm"], { now, coast }).gaps.find((g) => g.country === "pl")
              ?.why,
        );
      };
      const during = await why(DURING);
      expect(store.summary(DURING).includes("for the sea or coast: poland 1")).toBe(true);
      // (gone from the feed)
      answer = "<feed></feed>";
      expect(await why(DURING + POLL)).toEqual([undefined, undefined]);
      return during;
    };
    // in a file of its own, of which nothing can be drawn
    expect(await gapsOf([POZNAN], [COAST])).toEqual(["coast", "areas"]);
    // in a file next to a district
    expect(await gapsOf([POZNAN, COAST])).toEqual(["coast", "areas"]);
    // an area on land is missing too
    expect(await gapsOf([COAST], [["Zatoka", "EMMA_ID:PL801"]])).toEqual(["areas", "areas"]);
    expect(await gapsOf([POZNAN, COAST, ["Zatoka", "EMMA_ID:PL801"]])).toEqual(["areas", "areas"]);
  });

  it("is sure of the coast only if it is that in every language", () => {
    const both = capFor(POZNAN, ["Western coastal zone", "EMMA_ID:PL803"]);
    expect(parseCap(both, "x", undefined, { osm })).toMatchObject({ coast: [ENDS], unplaced: [] });
    const last = both.lastIndexOf("Western coastal zone");
    const other = `${both.slice(0, last)}Zachodniopomorskie${both.slice(last + 20)}`;
    expect(parseCap(other, "x", undefined, { osm })).toMatchObject({ coast: [], unplaced: [ENDS] });
  });

  it("reads the file for that: the feed has one language", async () => {
    const both = capFor(["Western coastal zone", "EMMA_ID:PL803"]);
    const last = both.lastIndexOf("Western coastal zone");
    const other = `${both.slice(0, last)}Zachodniopomorskie${both.slice(last + 20)}`;
    const seen = async (file: string) => {
      const asked: string[] = [];
      const impl = (async (url: string) => {
        asked.push(url.slice(url.lastIndexOf("/") + 1));
        return new Response(
          url.endsWith("/w")
            ? file
            : `<feed>${entry("w", "EMMA_ID:PL803", "Western coastal zone")}</feed>`,
        );
      }) as typeof fetch;
      const store = new MeteoAlarm(["pl"], "test", impl, osm);
      await store.poll(DURING);
      await store.poll(DURING + 5 * 60_000);
      // (once, not at every poll)
      expect(asked.filter((name) => name === "w")).toHaveLength(1);
      return store.mapFeeds(DURING + 5 * 60_000)[0];
    };
    expect(await seen(both)).toMatchObject({ missing: false, coast: true });
    expect(await seen(other)).toMatchObject({ missing: true, coast: false });
    // (a file that warns without saying where)
    expect(await seen(capFor())).toMatchObject({ missing: true, coast: false });
  });

  it("isn't sure of the coast while a file can't be read, which may be for the land", async () => {
    let feed = "";
    const impl = (async (url: string) =>
      url.endsWith("/w1")
        ? new Response("", { status: 503 })
        : new Response(
            url.endsWith("/w0")
              ? capFor(["Western coastal zone", "EMMA_ID:PL803"])
              : `<feed>${feed}</feed>`,
          )) as typeof fetch;
    const store = new MeteoAlarm(["pl"], "test", impl, osm);
    feed = entry("w0", "EMMA_ID:PL803", "Western coastal zone");
    await store.poll(DURING);
    expect(store.mapFeeds(DURING)).toMatchObject([{ missing: false, coast: true }]);
    feed += entry("w1", POZNAN[1], POZNAN[0]);
    const next = DURING + 5 * 60_000;
    await store.poll(next);
    expect(store.mapFeeds(next)).toMatchObject([{ missing: true, coast: true, checked: DURING }]);
  });

  it("forgets a warning that has ended before the next poll", async () => {
    const feed = `<feed>${entry("w", "EMMA_ID:PL803", "Western coastal zone")}</feed>`;
    const file = capFor(["Western coastal zone", "EMMA_ID:PL803"]);
    const impl = (async (url: string) =>
      new Response(url.endsWith("/w") ? file : feed)) as typeof fetch;
    const store = new MeteoAlarm(["pl"], "test", impl, osm);
    const ends = ENDS;
    await store.poll(ends - 60_000);
    expect(store.mapFeeds(ends - 1)[0]?.coast).toBe(true);
    expect(store.mapFeeds(ends + 1)[0]?.coast).toBe(false);
  });

  it("counts an outline once that many warnings share, so a storm doesn't fill the memory", async () => {
    // 40 warnings for an area of 100,000 points: more than the 3 million that may be kept
    const circle = Array.from({ length: 100_000 }, (_, i): At => {
      const angle = (i / 99_999) * 2 * Math.PI;
      return [20 + Math.cos(angle), 55 + Math.sin(angle)];
    });
    const large = new OsmAreas({
      licence: "",
      lines: [encodePolyline(circle, AREA_PRECISION)],
      areas: { lt: [["a", "0"]] },
    });
    const ids = Array.from({ length: 40 }, (_, i) => `w${i}`);
    const feed = `<feed>${ids.map((id) => entry(id, "EMMA_ID:LT001")).join("")}</feed>`;
    const cap = capFor(["A", "EMMA_ID:LT001"]);
    const answer = (async (url: string) =>
      new Response(url.includes("feeds-poland") ? cap : feed)) as typeof fetch;
    const store = new MeteoAlarm(["lt"], "test", answer, large);
    const failed: string[] = [];
    await store.poll(DURING, (line) => failed.push(line));
    expect(failed).toEqual([]);
    expect(store.summary(DURING)).toContain("40 warnings");
  });
});

it("places all six DHMZ sea regions, with holes for the islands and a gap for older maps", async () => {
  for (const [code, name, point] of [
    ["HR801", "West Istrian coast region", [13.47, 45.07]],
    ["HR802", "Kvarner i Kvarneric region", [14.06, 44.66]],
    ["HR803", "Velebit channel region", [14.89, 44.68]],
    ["HR804", "North Dalmatia region", [15.16, 43.75]],
    ["HR805", "Middle Dalmatia region", [15.78, 43.15]],
    ["HR806", "South Dalmatia region", [17.26, 42.61]],
  ] as const) {
    const id = `EMMA_ID:${code}`;
    const xml = capFor([name, id]);
    const [w] = parseCap(xml, "x", "DHMZ", { osm }).warnings;
    expect(w?.warning.source).toBe("dhmz");
    expect(
      w?.shapes.some((s) => inShape([...point], s)),
      code,
    ).toBe(true);
    expect(
      w?.shapes.some((s) => inShape([16.55, 43.31], s)),
      "Brač",
    ).toBe(false);
    expect(
      w?.shapes.some((s) => inShape([16.45, 43.52], s)),
      "Split",
    ).toBe(false);
  }
  const mixed = capFor(
    ["Middle Dalmatia region", "EMMA_ID:HR805"],
    ["Splitsko-dalmatinska", "EMMA_ID:HR017"],
  );
  expect(parseCap(mixed, "x", "DHMZ", { osm }).warnings).toMatchObject([
    { warning: { source: "dhmz" }, shapes: { length: 1 } },
    { warning: { source: "meteoalarm", areasMissing: true }, shapes: { length: 1 } },
  ]);
  const cap = capFor(["Middle Dalmatia region", "EMMA_ID:HR805"]);
  const impl = (async (url: string) =>
    new Response(
      url.endsWith("/w") ? cap : `<feed>${entry("w", "EMMA_ID:HR805")}</feed>`,
    )) as typeof fetch;
  const store = new MeteoAlarm(["hr"], "test", impl, osm);
  await store.poll(DURING);
  const all = new WarningStore("test", impl, [], { store, own: [], asked: [] });
  const map = (sources: string[]) => all.onMap(["hr"], sources, { now: DURING, coast: true });
  expect(map(["meteoalarm"]).warnings).toHaveLength(0);
  expect(map(["meteoalarm"]).gaps.find((g) => g.country === "hr")?.why).toBe("coast");
  expect(map(["meteoalarm", "dhmz"]).warnings).toMatchObject([{ source: "dhmz" }]);
  expect(map(["meteoalarm", "dhmz"]).gaps.find((g) => g.country === "hr")).toBeUndefined();
  expect(
    parseCap(capFor(["Kvarner", "EMMA_ID:HR805"]), "x", "DHMZ", { osm }).warnings,
  ).toHaveLength(0);
});
