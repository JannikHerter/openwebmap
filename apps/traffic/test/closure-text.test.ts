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
    "Vollsperrung beider Fahrspuren",
    "Sonntagstraße, grundhafter Ausbau",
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
    "Vollsperrung stadteinwärts",
    "einseitige Sperrung",
    "Vollsperrung einer Fahrspur",
    "Vollsperrung des Rathausplatzes, eine Fahrspur bleibt frei",
    "samstags voll gesperrt",
    "Vollsperrung Mo-Fr",
    "Vollsperrung in den Ferien",
    "Vollsperrung in den Sommerferien",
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
    const { periods, unsure } = datesIn(text);
    return [...periods.flatMap(({ start, end }) => [iso(start), iso(end)]), unsure];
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
  });

  it("keeps two periods apart, and isn't sure of two that don't belong together", () => {
    const [first, second] = [
      ["2026-09-30T22:00:00.000Z", "2026-10-10T22:00:00.000Z"],
      ["2027-01-31T23:00:00.000Z", "2027-02-10T23:00:00.000Z"],
    ];
    const [a, b] = ["01.10.2026 bis 10.10.2026", "01.02.2027 bis 10.02.2027"];
    expect(read(`vom ${a} und vom ${b}`)).toEqual([...first, ...second, false]);
    expect(read(`${b}, ${a}`)).toEqual([...first, ...second, false]);
    expect(read(`Vollsperrung vom ${a}. Vollsperrung vom ${b}`)).toEqual([
      ...first,
      ...second,
      false,
    ]);
    // the same twice, two that follow each other
    expect(read(`${a}\nVollsperrung ${a}`)).toEqual([...first, false]);
    expect(read(`${a} und 11.10.26 bis 12.10.26`)).toEqual([
      first[0],
      "2026-10-12T22:00:00.000Z",
      false,
    ]);
    expect(read(`Ausbau vom ${a}, Restarbeiten vom ${b}`)).toEqual([...first, ...second, true]);
    // one within the other
    expect(read(`01.03.2026 bis 30.06.2027, ${b}`)).toEqual([
      "2026-02-28T23:00:00.000Z",
      "2027-06-30T22:00:00.000Z",
      true,
    ]);
  });

  it("isn't sure of anything less", () => {
    expect(read("ab dem 11.01.2027")).toEqual(["2027-01-10T23:00:00.000Z", undefined, true]);
    // (sure if the record doesn't end later, see `closedWithin`)
    expect(read("vstl. bis: 10.12.2026")).toEqual([undefined, "2026-12-10T23:00:00.000Z", false]);
    for (const text of [
      "vom 31.02.2027 bis 45.13.2027",
      // (a typo that stood in Brandenburg's file)
      "vom 16.06.025 bis 31.12.2026",
      "vom 01.10.2026 bis 10.10.2026, ab 01.02.2027 wieder",
    ])
      expect([text, read(text).at(-1)]).toEqual([text, true]);
  });

  it.each([
    "voraussichtlich bis Ende Januar",
    "Vollsperrung vom 05.01. bis 09.01.",
    "ab Mitte Januar 2027",
    "am 12.01.2027",
    "am 12. Januar",
    "am 5.1",
    "Vollsperrung (Februar)",
    "Ende Jan. 2027",
    "5. Mai",
    "05.01.2027",
    "vom 05.01.2027 bis 09.01.",
    "vom 05.01.2027 7:00 bis 09.01.2027",
    "kommende Woche",
    "im Februar",
    "in der 3. KW",
    "ab 2027",
    "bis Ende des Jahres",
    "von 01/2027 bis 03/2027",
    "2027-01-12",
    "nach Weihnachten",
    "Dauer: zwei Wochen",
  ])("knows that it doesn't understand: %s", (text) => expect(read(text).at(-1)).toBe(true));

  it.each([
    "Deckenerneuerung auf 7,5 km",
    "HWSB 2021 - Beräumung und Instandsetzung",
    "2. BA, TA 2.5. Grundhafter Ausbau S 24",
    "Umleitung über Straße des 9. November",
    "August-Bebel-Straße, Durchlass bis 2.5 m",
    "Knoten B 96 / Maiweg, 3. BA",
    "Havarie (RB2026-1137), Julius-Seifert-Straße",
  ])("sees no date in: %s", (text) => expect(read(text)).toEqual([false]));
});
