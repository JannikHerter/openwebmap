import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { berlinTime, closedPart, createBerlinSource, parseBerlin } from "../src/sources/berlin.ts";
import { geoJsonFeatures, siteItems } from "../src/sources/sites.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

type Features = Parameters<typeof parseBerlin>[0];
const fixture = (name: string): Features =>
  geoJsonFeatures(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const NOW = Date.parse("2026-12-25T12:00:00Z");

const tic = fixture("berlin-tic.json");
const viz = fixture("berlin-viz.json");

/** What the router does with each report. */
function effects(sites = parseBerlin(tic, viz), now = NOW): Record<string, string> {
  return Object.fromEntries(
    siteItems("berlin", sites, now).map(({ event, closure, oneWay }) => [
      event.id.replace("berlin:", ""),
      closure ? `${closure}${oneWay ? " one way" : ""}` : `shown as ${event.kind}`,
    ]),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Berlin", () => {
  it("closes a road where both files agree on it", () => {
    expect(effects()).toEqual({
      // Luisenstraße, both ways, and the street beside it that the record draws as well
      "LMS-BR-420746": "hard",
      "LMS-BR-420746~2": "hard",
      // Chausseestraße, one way, without the 13 m of a side street
      "LMS-BR-400896": "hard one way",
      "LMS-BR-387548": "hard one way",
      // Goltzstraße: the files draw the first piece in opposite directions
      "LMS-BR-376498": "shown as closure",
      "LMS-BR-376498~2": "hard one way",
      // Westfälische Straße: likewise, and "Vollsperrung" with one direction in the text
      "LMS-BR-409870": "shown as closure",
      // Jägerstraße: only a point in the newer file
      "LMS-BR-429982": "shown as closure",
      // Mühlenstraße: "Vollsperrung", but only narrowed by now
      "LMS-BR-374530": "shown as roadworks",
      "LMS-BR-374530~2": "shown as roadworks",
      // the way into a side street
      "LMS-BR-427206": "shown as roadworks",
      // only in the newer file: which direction? ("Vollsperrung" on the Heerstraße)
      "LMS-BR-430910": "shown as closure",
      "LMS-BR-417792": "shown as closure",
      // lorries only, broken traffic lights
      "LMS-BR-393786": "shown as other",
      "LMS-BR-432170": "shown as other",
      // only in the editors' file, the tunnel on some nights
      "VIZ-1322-2026": "shown as closure",
      "VIZ-525-2025": "shown as closure",
    });
  });

  it("opens the road when the newer file drops the report", () => {
    const left = effects(parseBerlin([], viz));
    expect(Object.keys(left).sort()).toEqual(["VIZ-1322-2026", "VIZ-525-2025"]);
  });

  it("closes nothing without the editors' details", () => {
    expect(Object.values(effects(parseBerlin(tic, [])))).not.toContain("hard");
  });

  it("opens the road when the reporting office's text does", () => {
    const saying = (content: string) => {
      const changed = tic.map((f) => ({ ...f, properties: { ...f.properties, content } }));
      return Object.values(effects(parseBerlin(changed, viz))).filter((e) => e.startsWith("hard"));
    };
    expect(saying("gesperrt, Bauarbeiten, eine Umleitung ist eingerichtet")).toHaveLength(5);
    for (const content of [
      "gesperrt für LKW über 3,5 t",
      "Fahrbahn verengt",
      "rechter Fahrstreifen gesperrt, Bauarbeiten",
      "nachts gesperrt",
      "wieder frei",
      "nicht mehr gesperrt",
      "Bauarbeiten",
    ])
      expect([content, saying(content)]).toEqual([content, []]);
    // … and is only a penalty when it says something about time that isn't clear
    for (const content of [
      "gesperrt, Baupause vom 21.12.2026 bis 03.01.2027",
      "gesperrt, 7-16 h",
      "gesperrt, Arbeiten abgeschlossen",
      "nicht gesperrt, Bauarbeiten",
      "Sperrung entfällt",
      "gesperrt, nur Di und Do",
      // (what is closed then? only "Vollsperrung" is sure to be the road)
      "gesperrt vom 01.12.2026 bis 20.12.2026",
    ]) {
      const changed = tic.map((f) => ({ ...f, properties: { ...f.properties, content } }));
      const found = Object.values(effects(parseBerlin(changed, viz)));
      expect([content, found.filter((e) => e.startsWith("soft")).length]).toEqual([content, 5]);
      expect([content, saying(content)]).toEqual([content, []]);
    }
    expect(saying("voll gesperrt vom 01.12.2026 bis 20.12.2026")).toEqual([]);
    expect(saying("voll gesperrt vom 01.12.2026 bis 20.01.2027")).toHaveLength(5);
    // the next phase is none of the closure's business, unless it closes the road itself
    const next = "voll gesperrt. Im Anschluss folgen weitere Arbeiten";
    const edited = (content: string) => {
      const changed = viz.map((f) => ({ ...f, properties: { ...f.properties, content } }));
      return Object.values(effects(parseBerlin(tic, changed))).filter((e) => e === "hard").length;
    };
    expect(edited(`${next} (bis Anfang 2027)`)).toBeGreaterThan(0);
    expect(edited(`${next}, Vollsperrung ab 05.01.2027`)).toBe(0);
    // a street closed one way is a one-way street
    expect(saying("gesperrt, Einbahnstraßenregelung, Baustelle")).toEqual(
      Array(3).fill("hard one way"),
    );
  });

  it("ends a closure at the first of the two ends and shows the report until the last", () => {
    const id = "LMS-BR/r_LMS-BR/420746_";
    const until = (ticTo: string, vizTo: string, now: string) => {
      const one = tic.filter((f) => f.properties.id?.startsWith(id));
      const change = (f: (typeof tic)[number], to: string) => ({
        ...f,
        properties: { ...f.properties, validity: { ...f.properties.validity, to } },
      });
      const sites = parseBerlin(
        one.map((f) => change(f, ticTo)),
        viz.map((f) => change(f, vizTo)),
      );
      return effects(sites, Date.parse(now))["LMS-BR-420746"];
    };
    const [office, editors] = ["15.07.2027 23:59", "2026-12-28T17:00"];
    expect(until(office, editors, "2026-12-28T15:00:00Z")).toBe("hard");
    expect(until(office, editors, "2026-12-28T17:00:00Z")).toBe("shown as roadworks");
    expect(until(office, editors, "2027-07-16T12:00:00Z")).toBeUndefined();
    // the office gives none
    expect(until("", editors, "2027-07-16T12:00:00Z")).toBe("shown as roadworks");
    // the other way round
    expect(until("28.12.2026 17:00", "2027-07-15T23:59", "2026-12-28T17:00:00Z")).toBeUndefined();
    expect(until("28.12.2026 17:00", "", "2026-12-28T15:00:00Z")).toBe("hard");
  });

  it("notices when the reporting office's file stops, however new the editors' is", async () => {
    const answer = (features: Features) => new Response(JSON.stringify({ features }));
    const poll = (now: string) => {
      const fresh = viz.map((f) => ({ ...f, properties: { ...f.properties, tstore: now } }));
      stubFetch((url) => answer(url.includes("tic") ? tic : fresh));
      return createBerlinSource().poll(pollContext(now).ctx);
    };
    const snapshot = await poll("2026-12-25T12:00:00Z");
    const newest = new Date(snapshot.dataAt as number).toISOString();
    expect(newest).toMatch(/^2026-12-2/);
    await expect(poll("2027-01-02T12:00:00Z")).rejects.toThrow("nothing new in the feed");
  });

  it("ends a closure with its phase and shows the works after it", () => {
    const after = Date.parse("2027-01-05T12:00:00Z");
    expect(effects()["LMS-BR-387548"]).toBe("hard one way");
    // Gustav-Adolf-Straße until 31 December, "Im Anschluss folgen weitere Arbeiten"
    expect(effects(undefined, after)["LMS-BR-387548"]).toBe("shown as roadworks");
  });

  it("gives the event the place, both texts and the first end", () => {
    const [item] = siteItems("berlin", parseBerlin(tic, viz), NOW);
    expect(item?.event).toMatchObject({
      id: "berlin:LMS-BR-420746",
      measure: "roadClosed",
      blocking: true,
      description: [
        "Luisenstraße (Mitte), in beiden Richtungen zwischen Marienstraße und Schiffbauerdamm",
        "Bauarbeiten, Vollsperrung für Kfz-Verkehr",
        "gesperrt, Bauarbeiten",
      ],
      startsAt: "2026-08-31T05:00:00.000Z",
      endsAt: "2028-08-31T15:00:00.000Z",
    });
  });

  it("goes by the closed street's name, not by those of its cross streets", () => {
    const [report] = viz.filter((f) => f.properties.lms_id?.includes("/420746_"));
    const named = (street: string, section: string) => {
      const properties = { ...report?.properties, street, section };
      return parseBerlin(tic, [{ geometry: report?.geometry, properties }]).find((s) => s.street)
        ?.street;
    };
    const street = "Manfred-von-Richthofen-Straße (Tempelhof)";
    expect(named(street, "in beiden Richtungen zwischen Rumeyplan und Werner-Voß-Damm")).toBe(
      `${street}, in beiden Richtungen`,
    );
    expect(named(street, "Richtung S+U Tempelhof zwischen A-Straße und B-Straße")).toBe(street);
    expect(named("Monumentenstraße", "in beiden Richtungen, Kreuzung Kreuzbergstraße")).toBe(
      "Monumentenstraße, in beiden Richtungen, Kreuzung Kreuzbergstraße",
    );
  });

  it("reads which part of the road is closed", () => {
    const both = {
      severity: "Vollsperrung",
      direction: "Beidseitig",
      section: "in beiden Richtungen zwischen A-Straße und B-Straße",
    };
    const one = {
      severity: "Fahrtrichtungssperrung",
      direction: "Einseitig",
      section: "Richtung C-Platz zwischen A-Straße und B-Straße",
    };
    expect(closedPart({ ...both, content: "Rohrbruch, für Kfz-Verkehr voll gesperrt" })).toBe(
      "both",
    );
    for (const content of [
      "Baustelle, Fahrtrichtung gesperrt",
      "Baustelle, Fahrtrichtung stadteinwärts gesperrt",
      "Umleitungsstrecke, Fahrtrichtung gesperrt, Briesingstraße Richtung Bahnhofstraße gesperrt",
    ])
      expect(closedPart({ ...one, content })).toBe("one");
    expect(closedPart({ ...both, content: "Vollsperrung in Fahrtrichtung A-Straße" })).toBe("none");
    for (const content of [
      "Leitungsarbeiten, Fahrbahn auf einen Fahrstreifen verengt",
      "Vollsperrung in den Nächten jeweils von 21:30 Uhr - 05:45 Uhr",
      "Vollsperrung nachts",
    ])
      expect(closedPart({ ...both, content })).toBe("none");
    for (const content of [
      "BVG Bauarbeiten, Einfahrt gesperrt",
      "Leitungsbauarbeiten, Linksabbiegen in Daimlerstraße nicht möglich",
      "Bauarbeiten, südliche Umfahrung gesperrt",
    ])
      expect(closedPart({ ...one, content })).toBe("none");
  });

  it("reads both files' local times", () => {
    const summer = Date.parse("2026-10-05T05:00:00Z");
    expect(berlinTime("05.10.2026 07:00")).toBe(summer);
    expect(berlinTime("2026-10-05T07:00")).toBe(summer);
    expect(berlinTime("")).toBeNaN();
    expect(berlinTime(null)).toBeNaN();
  });
});
