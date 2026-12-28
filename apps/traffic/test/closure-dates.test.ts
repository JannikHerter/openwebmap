import { describe, expect, it } from "vitest";
import { datesIn } from "../src/closure-dates.ts";

const iso = (ms: number) => (Number.isNaN(ms) ? "" : new Date(ms).toISOString().slice(0, 13));
/** "start/end" of each period (UTC), and "?" when the text isn't fully understood. */
const read = (text: string, own?: Parameters<typeof datesIn>[1]) => {
  const { periods, unsure } = datesIn(text, own);
  return [...periods.map((p) => `${iso(p.start)}/${iso(p.end)}`), ...(unsure ? ["?"] : [])];
};

const OCTOBER = "2026-09-30T22/2026-10-10T22";
const FEBRUARY = "2027-01-31T23/2027-02-10T23";
const [october, february] = ["01.10.2026 bis 10.10.2026", "01.02.2027 bis 10.02.2027"];

describe("datesIn", () => {
  it("reads a closure and its period in one clause, whatever is left out of the first date", () => {
    for (const text of [
      "Vollsperrung vom 14.12.2026 bis 16.12.2026.",
      "Vollsperrung 14.12.26 - 16.12.26",
      "Kanalbau. Vollsperrung vom 14.12. bis zum 16.12.2026",
      "Vollsperrung im Zeitraum 14. bis 16.12.2026, Umleitung über die B 96",
      "VOLLSPERRUNG VOM 14.12.2026 BIS 16.12.2026",
      "Vom 14.12.2026 bis 16.12.2026\nVOLLSPERRUNG auf der B1, Magdeburger Landstraße",
      "3. Bauabschnitt vom 14.12.2026 bis 16.12.2026\n> VOLLSPERRUNG auf der L30",
      "VOLLSPERRUNG auf der L100. zwischen Krohnhorst und Milmersdorf vom 14.12.2026 bis 16.12.2026.",
      'VOLLSPERRUNG der L167, Neuruppin\nvom  14.12.2026 bis 16.12.2026 ab Abzweig "Ernst-Toller-Straße"',
    ])
      expect([text, ...read(text)]).toEqual([text, "2026-12-13T23/2026-12-16T23"]);
    expect(read("Vollsperrung vom 28.12. bis 03.01.2027")).toEqual(["2026-12-27T23/2027-01-03T23"]);
  });

  it("keeps the periods of a list apart", () => {
    for (const text of [
      `Vollsperrung vom ${october} und vom ${february}`,
      `Vollsperrung ${february}, ${october}`,
      `vom ${october} und vom ${february} Vollsperrung`,
    ])
      expect([text, ...read(text)]).toEqual([text, OCTOBER, FEBRUARY]);
    // the same twice, two that follow each other
    expect(read(`Vollsperrung ${october}\nVollsperrung ${october}`)).toEqual([OCTOBER]);
    expect(read(`Vollsperrung ${october} und 11.10.26 bis 12.10.26`)).toEqual([
      "2026-09-30T22/2026-10-12T22",
    ]);
    // … but not over the end of a line, or from two places
    for (const text of [
      `Vollsperrung\n${october}\n${february}\nNebenarbeiten`,
      `Vollsperrung vom ${october}. Vollsperrung vom ${february}`,
      `Vollsperrung der Talstraße ${october}. Vollsperrung der Bauernhofstraße ${february}`,
      `Talstraße\nVollsperrung ${october}\nBauernhofstraße\nVollsperrung ${february}`,
    ])
      expect([text, read(text).at(-1)]).toEqual([text, "?"]);
    // one within the other
    expect(read(`Vollsperrung 01.03.2026 bis 30.06.2027, ${february}`).at(-1)).toBe("?");
  });

  it("takes no period of anything else for the closure's", () => {
    expect(read(`Vorarbeiten vom ${october}, Vollsperrung vom ${february}`)).toEqual([
      FEBRUARY,
      "?",
    ]);
    expect(read(`Vollsperrung vom ${october}, vom ${february} Restarbeiten`)).toEqual([
      OCTOBER,
      "?",
    ]);
    for (const part of ["Bushaltestelle", "Nebenanlagen", "Parkbuchten", "Linksabbiegespur"])
      expect(read(`Sperrung der ${part} ${october}, Vollsperrung ${february}`)).toEqual([
        FEBRUARY,
        "?",
      ]);
    expect(read(`Vorarbeiten\n${october}\nVollsperrung\n${february}`)).toEqual([FEBRUARY, "?"]);
    for (const text of [
      `Vorarbeiten vom ${october}, danach Vollsperrung`,
      `Vollsperrung vom ${october} und vom ${february} Restarbeiten`,
      ...["Baupause", "Straße offen", "Außer", "keine Sperrung", "Unterbrechung"].flatMap((w) => [
        `${w} vom ${october}`,
        `Vollsperrung, ${w} vom ${october}`,
        `Vollsperrung. ${w} vom ${october}`,
      ]),
      `Arbeiten ruhen vom ${october}`,
      `Vollsperrung außer vom ${october}`,
      `Vollsperrung, Weihnachtsmarkt vom ${october}`,
      `Vollsperrung vom ${october} ausgesetzt`,
      `Vom ${october} Vollsperrung entfällt`,
      `vom ${october}`,
    ])
      expect([text, ...read(text)]).toEqual([text, "?"]);
  });

  it("lets a text repeat the record's own dates", () => {
    const own = { start: Date.parse("2026-10-01T05:00Z"), end: Date.parse("2026-10-10T22:00Z") };
    expect(read(`Kanalbau ${october}`, own)).toEqual([]);
    expect(read(`Straße offen ${october}`, own)).toEqual(["?"]);
    expect(read(`Kanalbau ${february}`, own)).toEqual(["?"]);
  });

  it("reads a lone end, and doubts a lone start", () => {
    for (const text of [
      "vstl. bis: 10.12.2026",
      "Kanalbau\nbis 10.12.2026",
      "Vollsperrung voraussichtlich bis 10.12.2026",
    ])
      expect([text, ...read(text)]).toEqual([text, "/2026-12-10T23"]);
    expect(read("Vollsperrung ab dem 11.01.2027")).toEqual(["2027-01-10T23/", "?"]);
    expect(read(`Vollsperrung vom ${october}, ab 01.02.2027 wieder`)).toEqual([OCTOBER, "?"]);
  });

  it.each([
    "vom 31.02.2027 bis 45.13.2027",
    // (a typo that stood in Brandenburg's file)
    "Vollsperrung vom 16.06.025 bis 31.12.2026",
    "Vollsperrung vom 05.01. bis 09.01.",
    "Vollsperrung vom 05.01.2027 bis 09.01.",
    "Vollsperrung vom 05.01.2027 7:00 Uhr bis 09.01.2027",
    "voraussichtlich bis Ende Januar",
    "ab Mitte Januar 2027",
    "am 12.01.2027",
    "am 12. Januar",
    "am 5.1",
    "Vollsperrung (Februar)",
    "5. Mai",
    "zweite Januarhälfte",
    "in der 3. KW",
    "KW2",
    "1. Quartal 2027",
    "ab 2027",
    "von 01/2027 bis 03/2027",
    "2027-01-12",
    "bis Ende des Jahres",
    "zwischen den Jahren",
    "nach Weihnachten",
    "nach Dreikönig",
    "kommende Woche",
    "Dauer: zwei Wochen",
    "14 Kalendertage",
    "etwa 14 AT",
    "eintägig",
    "7:00 bis 16:00",
    "7-16 h",
    "vormittags",
    "danach",
    "Arbeiten abgeschlossen",
    "Verkehrsfreigabe erfolgt",
    // not closed
    "Fahrbahn nicht gesperrt",
    "nicht mehr gesperrt",
    "ohne Vollsperrung",
    "Vollsperrung entfällt",
    "Vollsperrung verschoben",
    "Vollsperrung abgesagt",
    "Vollsperrung geplant",
    "Straße geräumt",
    // some days
    "Vollsperrung nur Di und Do",
    "Vollsperrung Sa/So",
    "Vollsperrung Di-Do",
    "Vollsperrung am WE",
    "Vollsperrung werkt.",
    // not all the time
    "Vollsperrung punktuell",
    "Vollsperrung teilweise",
    "Vollsperrung phasenweise",
    "Vollsperrung witterungsabhängig",
    "Vollsperrung je nach Baufortschritt",
    "Vollsperrung bei Veranstaltungen",
    "Vollsperrung temp.",
    "Vollsperrung zweitweise",
    // later
    "Vollsperrung nach Heiligabend",
    "Vollsperrung nach Ferienende",
    "Vollsperrung ab übermorgen",
    "Vollsperrung nach der Frostperiode",
    "Vollsperrung in der Saison",
    "Vollsperrung ab Jänner",
    // (capitals and a year aren't a code like "DN 150")
    "VOLLSPERRUNG AB ENDE 2026",
    "VOLLSPERRUNG NICHT VOR 2027",
    "VOLLSPERRUNG MITTE 2027",
    "HWSB 2021 - Beräumung und Instandsetzung",
  ])("knows that it doesn't understand: %s", (text) => expect(read(text).at(-1)).toBe("?"));

  /** Of real records, whose numbers and words have nothing to do with time. */
  it.each([
    "Deckenerneuerung auf 7,5 km",
    "2. BA, TA 2.5. Grundhafter Ausbau S 24",
    "Umleitung über Straße des 9. November",
    "Havarie (RB2026-1137), Julius-Seifert-Straße, Nähe Haus-Nr. 37",
    "August-Bebel-Straße, Durchlass bis 2.5 m",
    "Höckendorfer Straße 14-18a, in Höhe HG 30-68",
    "Bauernhofstraße, 04416 Markkleeberg",
    "Mendelssohn-Bartholdy-Straße 2 / Ecke Werdauer Straße",
    "Arbeiten im Bereich der Muldebrücke A 14",
    "Grundhafter Ausbau der K 7803 - zweiter Bauabschnitt",
    "Grundhafter Straßenausbau in 4 Verkehrssicherungsabschnitten",
    "Vollsperrung für Kfz-Verkehr, Pappelallee nicht betroffen",
    "Demontage, Erneuerung Trinkwasserleitung DN 150, Ausbau 110 KV",
    "0 - nicht frei fuer Blaulichtfahrzeuge Vollsperrung - kein Winterdienst",
    "das Enddatum ist technisch bedingt und sagt nichts über die tatsächliche Verkehrsfreigabe aus.",
    "Ab dem 04.06.2026 ist die Brücke für den Fußgängerverkehr freigegeben.",
    "Die Verkehrsführung wird je nach Baufortschritt angepasst.",
    "Die Verkehrssicherheit ist nicht mehr gegeben, so dass die Ausfahrt nicht möglich ist",
    "Am Junger-Löwe-Schacht, Fußgänger u. Transportübergang FAB 3 zu FAB 4",
  ])("sees nothing about time in: %s", (text) => expect(read(text)).toEqual([]));

  it("reads the start of an endless text, and doubts it", () => {
    expect(read(`Vollsperrung vom ${october}.${"\n".repeat(8000)}`)).toEqual([OCTOBER, "?"]);
    expect(read(`Kanalbau.${" Rohre".repeat(300)}`)).toEqual([]);
    expect(read(`Kanalbau.${" Rohre".repeat(400)}`)).toEqual(["?"]);
  });
});
