import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { berlinTime, closedPart, parseBerlin } from "../src/sources/berlin.ts";
import { geoJsonFeatures, siteItems } from "../src/sources/sites.ts";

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

  it("doesn't trust details older than the report's last change", () => {
    const changed = tic.map((f) => ({
      ...f,
      properties: { ...f.properties, tstore: "2026-12-24T08:00:00Z" },
    }));
    const found = Object.values(effects(parseBerlin(changed, viz)));
    expect(found.filter((e) => e.startsWith("hard"))).toEqual([]);
  });

  it("ends a closure with its phase and shows the works after it", () => {
    const after = Date.parse("2027-01-05T12:00:00Z");
    expect(effects()["LMS-BR-387548"]).toBe("hard one way");
    // Gustav-Adolf-Straße until 31 December, "Im Anschluss folgen weitere Arbeiten"
    expect(effects(undefined, after)["LMS-BR-387548"]).toBe("shown as roadworks");
  });

  it("gives the event the place, both texts and the newer file's end", () => {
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
      endsAt: "2028-08-31T21:59:00.000Z",
    });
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
    expect(closedPart({ ...one, content: "Baustelle, Fahrtrichtung gesperrt" })).toBe("one");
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
