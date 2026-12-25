import { describe, expect, it } from "vitest";
import { closingOf } from "../src/closure-text.ts";

/** Texts of real "Vollsperrung" records (Saxony, Schleswig-Holstein, December 2026). */
describe("closingOf", () => {
  it.each([
    "grundhafter Ausbau",
    "Schuby, Schulweg, Kanalsanierung. Vollsperrung der Fahrbahn",
    "Vollsperrung der Fahrbahn, sowie des Rad- & Gehwegs",
    "Vollsperrung mit Freihaltung der querenden Straßen",
    "1 - frei fuer Blaulichtfahrzeuge",
    "Tiefbau. Aufrechterhaltung Fußgängerverkehr",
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
  ])("open: %s", (text) => expect(closingOf(text)).toBe("none"));

  it("takes a detour over other main roads as a sign that the road itself is closed", () => {
    const text = "Stützwand und Gehweg am Sportplatz";
    expect(closingOf(text)).toBe("none");
    expect(closingOf(text, true)).toBe("hard");
  });
});
