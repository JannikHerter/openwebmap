import { describe, expect, it } from "vitest";
import { closingOf, datesIn } from "../src/closure-text.ts";

/** Texts of real "Vollsperrung" records (Saxony, Schleswig-Holstein, December 2026). */
describe("closingOf", () => {
  it.each([
    "grundhafter Ausbau",
    "Schuby, Schulweg, Kanalsanierung. Vollsperrung der Fahrbahn",
    "Vollsperrung der Fahrbahn, sowie des Rad- & Gehwegs",
    "Vollsperrung mit Freihaltung der querenden Straßen",
    "1 - frei fuer Blaulichtfahrzeuge",
    "Tiefbau. Aufrechterhaltung Fußgängerverkehr",
    "Zufahrt bis Baustelle frei",
    "in beiden Fahrtrichtungen gesperrt",
    "Vollsperrung der Fahrbahn, Umleitung für Lkw über die B 96",
    "Geh- und Radverkehr freigegeben",
    "Baustelle am Nachtigallenweg",
    "das Enddatum ist technisch bedingt und sagt nichts über die tatsächliche Verkehrsfreigabe aus",
  ])("closed: %s", (text) => expect(closingOf(text)).toBe("hard"));

  it.each([
    "Land- und forstwirtschaftlicher Verkehr frei. Baustellenfahrzeuge frei",
    "Anlieger frei",
    "Vollsperrung der Fahrbahn (Wanderbaustelle)",
    "Vollsperrung der Fahrbahn in 50 Meter-Abschnitten",
    "Vollsperrung der Straße bauabschnittweise",
    "grundhafte Erneuerung in 2 Bauabschnitten",
    "Sondernutzung Baustellenreinrichtung",
  ])("a penalty: %s", (text) => expect(closingOf(text)).toBe("soft"));

  it.each([
    "Vollsperrung im Zeitraum 12.10.26 bis 23.10.26. Im Anschluss erfolgen weitere Bauabschnitte mit Lichtsignalanlage.",
    "Zufahrt vom Kreisverkehr Richtung Königstein frei. Baumfällarbeiten werden aus dieser Richtung mit Ampel-Schaltung gesteuert.",
    "Kreuzungsbereich Brückenstraße - Mühlenstraße befahrbar",
    "Arbeiten 110 KV mit temporären Vollsperrungen",
    "Dauer ca. 1-2 Stunden im Zeitraum 07:00 bis 15:00 Uhr.",
    "Vollsperrung der Fahrbahn (1 Tag)",
    "Die Arbeiten beginnen nach der Winterpause am 11.01.2027.",
    "Stellung Betonpumpe/ Anlieferungen",
    "halbseitige Sperrung oder Vollsperrung der Fahrbahn nach Bedarf",
    "Überschüttung Radweg für Abtransport Windkraftanlage",
    "Vollsperrung des Rad- & Gehwegs Palisadenweg",
    "Heiligenhafen, Stadtpark, Umgestaltung. Vollsperrung des Stadtparks",
    "Vollsperrung der Privatstraßen als Baustellenzufahrten",
    "der Kreuzungsbereich bleibt vorerst unberührt",
    // written for the test: nobody had any of these on the day the rules were made
    "Vollsperrung für Lkw",
    "Vollsperrung für Fahrzeuge über 7,5 t",
    "gesperrt für LKW über 3,5 t",
    "Vollsperrung in Fahrtrichtung Dresden",
    "Sperrung der Richtungsfahrbahn",
    "Einbahnstraßenregelung",
    "Fahrbahn verengt",
    "rechter Fahrstreifen gesperrt, Bauarbeiten",
    "Baustellenampel",
    "nur am Wochenende",
    "Nachtsperrung",
    "Vollsperrung in der Nacht",
    "nachts gesperrt",
    "Vollsperrung aufgehoben",
    "wieder freigegeben",
    "seit dem 18.12.2026 wieder frei",
    "Durchfahrt möglich",
  ])("open: %s", (text) => expect(closingOf(text)).toBe("none"));

  it("takes a detour over other main roads as a sign that the road itself is closed", () => {
    const text = "Stützwand und Gehweg am Sportplatz";
    expect(closingOf(text)).toBe("none");
    expect(closingOf(text, true)).toBe("hard");
  });
});

describe("datesIn", () => {
  const iso = (ms: number) => (Number.isNaN(ms) ? undefined : new Date(ms).toISOString());
  const read = (text: string) => {
    const { start, end, unsure } = datesIn(text);
    return [iso(start), iso(end), unsure];
  };

  it("reads ranges of whole days, whatever is left out of the first date", () => {
    const range = ["2026-12-13T23:00:00.000Z", "2026-12-16T23:00:00.000Z", false];
    for (const text of [
      "Vollsperrung vom 14.12.2026 bis 16.12.2026.",
      "14.12.26 - 16.12.26",
      "vom 14.12. bis zum 16.12.2026",
      "14. bis 16.12.2026",
    ])
      expect(read(text)).toEqual(range);
    expect(read("28.12. bis 03.01.2027")[0]).toBe("2026-12-27T23:00:00.000Z");
    // two phases: from the first start to the last end
    expect(read("1.12.26 bis 2.12.26 und 4.12.26 bis 5.12.26")).toEqual([
      "2026-11-30T23:00:00.000Z",
      "2026-12-05T23:00:00.000Z",
      false,
    ]);
  });

  it("isn't sure of anything less", () => {
    expect(read("ab dem 11.01.2027")).toEqual(["2027-01-10T23:00:00.000Z", undefined, true]);
    expect(read("bis zum 10.12.2026")).toEqual([undefined, "2026-12-10T23:00:00.000Z", true]);
    expect(read("voraussichtlich bis Ende Januar")).toEqual([undefined, undefined, true]);
    expect(read("vom 31.02.2027 bis 45.13.2027")[2]).toBe(true);
    // (a typo that stood in Brandenburg's file)
    expect(read("vom 16.06.025 bis 31.12.2026")[2]).toBe(true);
    expect(read("Deckenerneuerung auf 7,5 km")).toEqual([undefined, undefined, false]);
  });
});
