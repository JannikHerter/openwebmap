import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanStreet,
  emptyStats,
  nameCase,
  OVERTURE_COUNTRIES,
  OVERTURE_STATES,
  type OvertureCountry,
  parseRow,
  sameStreet,
} from "./overture.ts";

/** Rows as overture-addresses.sql writes them (release 2026-12-16.0, trimmed). */
const row = (street: string, number: string, more: Partial<Record<string, string>> = {}) =>
  parseRow(
    [
      more.lon ?? "10",
      more.lat ?? "45",
      street,
      number,
      more.unit ?? "",
      more.pc ?? "",
      more.city ?? "",
      ...(more.levels ?? "Town").split(">"),
    ].join("\t"),
  );
const convert = (c: OvertureCountry, ...rows: ReturnType<typeof row>[]) =>
  cleanStreet(rows, c, emptyStats());
/** "street number, locality, postcode town" of a row's address. */
const line = (c: OvertureCountry, ...args: Parameters<typeof row>) => {
  const [a] = convert(c, row(...args));
  return a && [`${a.s.default} ${a.n}`, a.loc, `${a.pc ?? ""} ${a.city.default}`.trim()].join(", ");
};

describe("Overture's addresses, per country", () => {
  it.each<[OvertureCountry, Parameters<typeof row>, string | undefined]>([
    // Germany: the village in brackets or behind (or before) a comma, or a code; "Str."
    [
      "de",
      ["Hauptstraße (Hohlstedt)", "40", { unit: "C", levels: "ST>Wallhausen" }],
      "Hauptstraße 40c, Hohlstedt, Wallhausen",
    ],
    [
      "de",
      ["An den Teichen, Carum", "7", { levels: "NI>Bakum" }],
      "An den Teichen 7, Carum, Bakum",
    ],
    [
      "de",
      ["Hinnenkamp, Burgstraße", "1", { levels: "NI>Damme, Stadt" }],
      "Burgstraße 1, Hinnenkamp, Damme",
    ],
    ["de", ["Gagern, Zum Anger", "30", { levels: "MV>Gagern" }], "Zum Anger 30, , Gagern"],
    ["de", ["Friedenstraße (NB)", "2", { levels: "HE>Wetzlar" }], "Friedenstraße 2, , Wetzlar"],
    [
      "de",
      ["Berner Straße (34-56)", "40", { levels: "NI>Lemwerder" }],
      "Berner Straße 40, , Lemwerder",
    ],
    [
      "de",
      ["Tessiner Str. (Petschow)", "3", { levels: "MV>Lieblingshof" }],
      "Tessiner Straße 3, Petschow, Lieblingshof",
    ],
    [
      "de",
      ["Dahlienweg", "9a", { pc: "28219", levels: "HB>Stadtgemeinde Bremen" }],
      "Dahlienweg 9a, , Bremen",
    ],
    [
      "de",
      ["Marktstraße", "3 B", { pc: "25524", levels: "SH>Itzehoe" }],
      "Marktstraße 3b, , 25524 Itzehoe",
    ],
    [
      "de",
      ["Leerer Landstraße -Po-", "8", { levels: "NI>Aurich, Stadt" }],
      "Leerer Landstraße 8, , Aurich",
    ],
    ["de", ["Moorweg-Wg-", "8", { levels: "NI>Aurich, Stadt" }], "Moorweg 8, , Aurich"],
    ["de", ["Rathausstraße 1-33", "14", { levels: "NI>Jade" }], "Rathausstraße 14, , Jade"],
    [
      "de",
      ["Bollenhagener Straße (1-79, 2-60)", "5", { levels: "NI>Jade" }],
      "Bollenhagener Straße 5, , Jade",
    ],
    [
      "de",
      ["Winterbahn 51-63 ung.", "53", { levels: "NI>Ovelgönne" }],
      "Winterbahn 53, , Ovelgönne",
    ],
    [
      "de",
      ["Siedenlangenbeck Nr.", "5", { levels: "ST>Kuhfelde" }],
      "Siedenlangenbeck 5, , Kuhfelde",
    ],
    ["de", ["Straße des 17. Juni", "5", { levels: "TH>Uder" }], "Straße des 17. Juni 5, , Uder"],
    ["de", ["Ortsteil Sereetz", "999", { levels: "SH>Ratekau" }], undefined],
    ["de", ["Thülen", "9973", { levels: "NW>Brilon" }], undefined],
    ["de", ["Pseudostraße", "1", { levels: "NW>Köln" }], undefined],
    ["de", ["Venloer Straße", "1503", { levels: "NW>Köln" }], "Venloer Straße 1503, , Köln"],
    ["de", ["Große Kiesau 5/", "6", { levels: "SH>Lübeck, Hansestadt" }], undefined],
    // the exponent of the number in its own column, capitals, an accent as an apostrophe
    [
      "it",
      [
        "VIA PIETRO COLLETTA",
        "2",
        { unit: "D", levels: "Emilia-Romagna>Reggio nell'Emilia>Reggio nell'Emilia" },
      ],
      "Via Pietro Colletta 2D, , Reggio nell'Emilia",
    ],
    ["it", ["LOCALITA' CIPRESSINO", "3"], "Località Cipressino 3, , Town"],
    ["it", ["VIA DELL'ACQUA", "12", { unit: "BIS" }], "Via dell'Acqua 12 bis, , Town"],
    [
      "es",
      ["PLAZA MAYOR", "6", { pc: "05296", levels: "Adanero" }],
      "Plaza Mayor 6, , 05296 Adanero",
    ],
    ["es", ["CALLE PRADO DEL", "9"], "Calle del Prado 9, , Town"],
    ["es", ["CALLE VIRGEN (DE LA)", "8"], "Calle de la Virgen 8, , Town"],
    ["es", ["CALLEJA, LA FUENTE", "9"], "Calleja la Fuente 9, , Town"],
    ["es", ["CALLEJA, CALLEJON SAN ROQUE", "9"], "Calleja San Roque 9, , Town"],
    ["es", ["CASERIO SAHUCO, EL", "9"], "Caserio el Sahuco 9, , Town"],
    ["es", ["LUGAR TAMEIRON,O", "9"], "Lugar o Tameiron 9, , Town"],
    ["es", ["PUERTO MAJOR", "9"], "Carrer Major 9, , Town"],
    ["es", ["CALLE ERES, DE LES", "2"], "Calle de les Eres 2, , Town"],
    ["es", ["CARRER DELS PINS", "3"], "Carrer dels Pins 3, , Town"],
    // no number, a sector and a plot of the cadastre: nobody's address
    ["es", ["CALLE MAYOR", "S-N"], undefined],
    ["es", ["DISEMINADOS SECTOR NUM 1", "2146"], undefined],
    ["es", ["POLIGONO 5 PARCELA 12", "1"], undefined],
    // abbreviated types, a flat in `unit`, the post's suffix of a town
    [
      "pt",
      ["R PROF YOLANDA FREITAS", "2", { unit: "RC DTO", pc: "2450-284", levels: "NAZARÉ" }],
      "Rua Prof Yolanda Freitas 2, , 2450-284 Nazaré",
    ],
    [
      "pt",
      ["TV DA IGREJA", "1OA", { levels: "SERZEDELO GMR" }],
      "Travessa da Igreja 10A, , Serzedelo",
    ],
    ["pt", ["SEM DESIGNACAO", "3"], undefined],
    ["pt", ["RUA NOVA", "3", { levels: "VEIROS ETZ" }], "Rua Nova 3, , Veiros"],
    ["pt", ["RUA NOVA", "3", { levels: "RIO MAU VCD" }], "Rua Nova 3, , Rio Mau"],
    ["pt", ["RUA NOVA", "3", { levels: "RIO MAU" }], "Rua Nova 3, , Rio Mau"],
    ["pt", ["RUA NOVA", "3", { levels: "PONTE DE SOR" }], "Rua Nova 3, , Ponte de Sor"],
    [
      "fr",
      ["Impasse des Oliviers", "141e", { pc: "30380", levels: "Saint-Christol-lez-Alès" }],
      "Impasse des Oliviers 141e, , 30380 Saint-Christol-lez-Alès",
    ],
    [
      "sk",
      ["Suvorovova", "524/6", { pc: "97271", levels: "Trenčiansky>Nováky>Nováky" }],
      "Suvorovova 524/6, , 972 71 Nováky",
    ],
    [
      "pl",
      ["", "8", { pc: "42-286", levels: "śląskie>Koszęcin>Piłka" }],
      "Piłka 8, , 42-286 Piłka",
    ],
    [
      "pl",
      ["ul. Agrestowa", "32", { levels: "dolnośląskie>Wrocław>Wrocław" }],
      "Agrestowa 32, , Wrocław",
    ],
    // a farm's name instead of a number; the kind of place behind its name
    ["ee", ["", "Sillaotsa", { levels: "Harju maakond>Lääne-Harju vald>Kulna küla" }], undefined],
    [
      "ee",
      ["Tamme tee", "6/2", { levels: "Harju maakond>Lääne-Harju vald>Kulna küla" }],
      "Tamme tee 6/2, , Kulna",
    ],
    [
      "fi",
      ["Jäniskalliontie", "6", { pc: "18300", levels: "HEINOLA KK" }],
      "Jäniskalliontie 6, , 18300 Heinola",
    ],
    [
      "si",
      ["Lopar", "18a", { pc: "6273", city: "Marezige", levels: "Obalno-kraška>Koper>Lopar" }],
      "Lopar 18a, , 6273 Marezige",
    ],
    ["hr", ["Rebar", "85A", { pc: "10163", levels: "Zagreb" }], "Rebar 85A, , 10163 Zagreb"],
    ["hr", ["Nema naziva - Luke", "3", { levels: "14/1 Vela Luka" }], "Luke 3, , Vela Luka"],
    [
      "si",
      [
        "Setnica - del",
        "4",
        { city: "Dobrova", levels: "Osrednjeslovenska>Dobrova>Setnica - del" },
      ],
      "Setnica 4, , Dobrova",
    ],
    ["is", ["Erluás", "26", { levels: "Selfoss, dreifbýli" }], "Erluás 26, , Selfoss"],
  ])("%s %j", (country, args, expected) => {
    expect(line(country, ...args)).toBe(expected);
  });

  it("gives both names of a bilingual street, to find OSM's by either", () => {
    expect(convert("hr", row("Ulica Kašćuni - Via Castion", "47"))[0]?.s).toEqual({
      default: "Ulica Kašćuni - Via Castion",
      hr: "Ulica Kašćuni",
      it: "Via Castion",
    });
  });

  it("writes names in capitals as people do and leaves others alone", () => {
    expect(nameCase("VIA XX SETTEMBRE")).toBe("Via XX Settembre");
    expect(nameCase("PRAÇA DE D. JOÃO II")).toBe("Praça de D. João II");
    expect(nameCase("RUA D CARLOS I")).toBe("Rua D Carlos I");
    expect(nameCase("VIA D'AZEGLIO")).toBe("Via d'Azeglio");
    expect(nameCase("CARRER DE L'ESGLÉSIA")).toBe("Carrer de l'Església");
    expect(nameCase("Rue de la Paix")).toBe("Rue de la Paix");
  });
});

describe("a street's addresses", () => {
  it("writes a number once for its flats and entrances, again for another house of it", () => {
    const stats = emptyStats();
    const out = cleanStreet(
      [
        row("Main", "5", { unit: "1 F" }),
        row("Main", "5", { unit: "2 F" }),
        row("Main", "5", { lat: "45.0005" }), // 56 m on: another entrance
        row("Main", "5", { lat: "45.01" }), // 1.1 km on: the other end of the town
      ],
      "hr",
      stats,
    );
    expect(out.map((a) => a.lat)).toEqual([45, 45.01]);
    expect(stats).toMatchObject({ rows: 4, repeated: 2, written: 2 });
  });

  it("drops the numbers that share one point: the street's, not the houses'", () => {
    const stats = emptyStats();
    const rows = ["1", "3", "5", "7"].map((n) => row("Main", n));
    const out = cleanStreet([...rows, row("Main", "9", { lat: "45.001" })], "it", stats);
    expect(out.map((a) => a.n)).toEqual(["9"]);
    expect(stats.guessed).toBe(4);
    // one house's letters do share a point
    expect(convert("it", ...["1A", "1B", "1C", "1D"].map((n) => row("Main", n)))).toHaveLength(4);
  });

  it("tells the streets of a sorted file apart by name, town and postcode", () => {
    const a = row("Main", "1", { pc: "1000" });
    expect(sameStreet(a, row("Main", "2", { pc: "1000" }))).toBe(true);
    expect(sameStreet(a, row("Main", "2", { pc: "2000" }))).toBe(false);
    expect(sameStreet(a, row("Main", "2", { pc: "1000", levels: "Other" }))).toBe(false);
  });

  it("marks where its addresses come from", () => {
    for (const c of OVERTURE_COUNTRIES)
      expect(convert(c, row("Main", "1", { levels: "A>B>Town" }))).toEqual([
        expect.objectContaining({ c, src: `ov-${c}`, lon: 10, lat: 45 }),
      ]);
  });
});

// The licences ask for a source note: each country's dataset, named in the legal notice in six
// languages and in the Android app's four, with the release of Overture that the script takes.
describe("the source notes", () => {
  const DATASETS: Record<OvertureCountry, string | string[]> = {
    // each state of it is a publisher of its own
    de: [
      "© GeoBasis-DE/LGB (2026), Daten geändert",
      "GeoBasis-DE / Landesamt GeoInformation Bremen",
      "Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung",
      "Hessische Verwaltung für Bodenmanagement und Geoinformation",
      "©GeoBasis-DE/MV/CC BY 4.0 (Quelle verändert)",
      "© GeoBasis-DE/LGLN 2026, Daten geändert",
      "GeoBasis DE/LVGL-SL (2026)",
      "GeoBasis-DE / LVermGeo ST",
      "©GeoBasis-DE/LVermGeo SH/CC BY 4.0 (Quelle verändert)",
      "GDI-Th",
    ],
    ee: "Aadressiandmete süsteem",
    es: "scne.es",
    fi: "Ryhti",
    fr: "Base Adresse Nationale",
    hr: "Adrese INSPIRE",
    is: "Staðfangaskrá",
    it: "ANNCSU",
    lu: "BD-Adresses",
    pl: "Państwowy Rejestr Granic",
    pt: "Base Nacional de Moradas",
    si: "Register naslovov",
    sk: "Register adries",
  };
  const repo = resolve(import.meta.dirname, "../../..");
  const read = (f: string) => readFileSync(resolve(repo, f), "utf8");
  const release = /^OVERTURE_ADDRESSES_RELEASE="(.+)"$/m.exec(
    read("scripts/data/download-addresses.sh"),
  )?.[1];

  it.each([
    ...["", "ar/", "fr/", "nl/", "tr/"].map((l) => `apps/web/public/${l}legal-notice.html`),
    "apps/web/public/impressum.html",
    ...["", "-de", "-fr", "-nl"].map((l) => `apps/android/app/src/main/res/values${l}/strings.xml`),
  ])("%s", (file) => {
    const text = read(file);
    expect(release).toBeDefined();
    expect(text).toContain(release);
    for (const c of OVERTURE_COUNTRIES)
      for (const d of [DATASETS[c]].flat()) expect(text).toContain(d);
    expect(DATASETS.de).toHaveLength(OVERTURE_STATES.de?.length ?? 0);
  });
});
