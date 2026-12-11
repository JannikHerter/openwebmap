import { describe, expect, it } from "vitest";
import { fold, normHn, queryText } from "./coverage.ts";
import {
  bestParser,
  bevExpand,
  bevLocality,
  bevParser,
  bevStreet,
  bevTable,
  expandStreet,
  hkDeParser,
  houseNumber,
  luParser,
  lv95ToWgs84,
  mgiGkToWgs84,
  municipalityName,
  splitCsv,
  stripQualifier,
  swissParser,
  swissStreet,
  utmToWgs84,
} from "./registers.ts";

// trimmed real lines of the publishers' files (2026-10/11), see docs/data-sources/addresses.md
const HK_BW =
  "N;DEBWhk01000aJYlW;A;08;Baden-Württemberg;2;Karlsruhe;36;Enzkreis;031;Kieselbronn;0000;;02410;In den Essiggärten;13;;32;481743.290;5420296.300;;;;;;2026-10-08";
const HK_SN =
  "N;DESNALK0133000dU;A;14;Freistaat Sachsen;5;NUTS 2-Region Chemnitz;11;Kreisfreie Stadt Chemnitz;000;Stadt Chemnitz;0010;Zentrum;01570;Straße der Nationen;112;;33;354330.303;5634651.954;09111;Chemnitz;Sachs;Zentrum";
const HK_BE =
  ";DEBE00YY2GG000L4;A;11;Berlin;0;;00;;002;Friedrichshain-Kreuzberg;0201;Friedrichshain;10633;Pauline-Staegemann-Straße;6;;33;392931.938;5820647.869;;;;;;2026-10-01";
const HK_NW =
  "N;DENW01HK10000a7G;A;05;Nordrhein-Westfalen;9;Arnsberg;11;Bochum;000;Bochum;0000;;02787;Ückendorfer Str.;102;;32;369980.950;5705743.088;2026-10-01";
const LU = [
  "﻿rue;numero;localite;code_postal;id_caclr_rue;id_caclr_bat;lat_wgs84;lon_wgs84;coord_est_luref;coord_nord_luref;id_geoportail;commune;lau2",
  "Kaesfurterstrooss;20;Hupperdange;9755;7984;210309;50.094893964700596;6.062940933927619;72473.0614;128979.71590000018;058F00436002710_7984_20;Clervaux;0501",
];
const BEST = [
  "EPSG:3812_x,EPSG:3812_y,EPSG:4326_lat,EPSG:4326_lon,address_id,box_number,house_number,municipality_id,municipality_name_de,municipality_name_fr,municipality_name_nl,postcode,postname_fr,postname_nl,street_id,streetname_de,streetname_fr,streetname_nl,region_code,status",
  "688470.16000,693395.15000,51.04940,4.91743,200001,,59,13013,,,Herselt,2230,,HERSELT/Ramsel,14602,,,Goorbaan,BE-VLG,current",
  "650133.16000,652693.60000,50.68483,4.37062,1522552,0003,21,25014,Braine-l'Alleud,Braine-l'Alleud,Eigenbrakel,1420,Braine-l'Alleud,,7700322,,\"Chaussée d'Alsemberg\",,BE-WAL,current",
  "650133.16000,652693.60000,50.68483,4.37062,1522553,,23,25014,,Braine-l'Alleud,Eigenbrakel,1420,Braine-l'Alleud,,7700322,,Chaussée d'Alsemberg,,BE-WAL,retired",
];

describe("coordinates", () => {
  it("converts ETRS89/UTM to WGS84", () => {
    // Pauline-Staegemann-Straße 6, Berlin: OSM's building node is at 13.4217904, 52.5254020
    const [lon, lat] = utmToWgs84(392931.938, 5820647.869, 33);
    expect(lon).toBeCloseTo(13.42179, 4);
    expect(lat).toBeCloseTo(52.5254, 4);
    const [lon32, lat32] = utmToWgs84(500000, 5420000, 32);
    expect(lon32).toBeCloseTo(9, 6);
    expect(lat32).toBeCloseTo(48.932, 2);
  });
});

describe("Austrian and Swiss coordinates", () => {
  it("converts MGI Gauss-Krüger as GDAL does", () => {
    // gdaltransform -s_srs EPSG:31256 / 31254 -t_srs EPSG:4326 (EPSG:1618's shift)
    const [lon, lat] = mgiGkToWgs84(14347.76, 300941.93, 31256) ?? [];
    expect(lon).toBeCloseTo(16.523859, 6);
    expect(lat).toBeCloseTo(47.8469866, 6);
    const [lonW, latW] = mgiGkToWgs84(81294.48, 233601.03, 31254) ?? [];
    expect(lonW).toBeCloseTo(11.4066391, 6);
    expect(latW).toBeCloseTo(47.2362711, 6);
    expect(mgiGkToWgs84(0, 0, 4326)).toBeUndefined();
  });

  it("converts LV95 within a metre of GDAL", () => {
    const [lon, lat] = lv95ToWgs84(2612677.919, 1266615.227);
    expect(Math.abs(lon - 7.6070398) * 75_000).toBeLessThan(1.5);
    expect(Math.abs(lat - 47.5501348) * 111_000).toBeLessThan(1.5);
  });
});

describe("text", () => {
  it("spells out abbreviated street names", () => {
    expect(expandStreet("Ückendorfer Str.")).toBe("Ückendorfer Straße");
    expect(expandStreet("Kölnstr.")).toBe("Kölnstraße");
    expect(expandStreet("Str. des 17. Juni")).toBe("Straße des 17. Juni");
    expect(expandStreet("Hauptstraße")).toBe("Hauptstraße");
  });

  it("drops register qualifiers and municipality prefixes", () => {
    expect(stripQualifier("Steinenberg (Tüb.)")).toBe("Steinenberg");
    expect(stripQualifier("Rue Paul Janson (JT)")).toBe("Rue Paul Janson");
    expect(municipalityName("Stadt Chemnitz")).toBe("Chemnitz");
    expect(municipalityName("Kieselbronn")).toBe("Kieselbronn");
  });

  it("writes house numbers as OSM does", () => {
    expect(houseNumber("3", "a")).toBe("3a");
    expect(houseNumber("3", "A")).toBe("3a");
    expect(houseNumber("18", "2")).toBe("18/2");
    expect(houseNumber("007")).toBe("7");
    expect(houseNumber("12", "1/2")).toBe("12 1/2");
  });

  it("splits CSV with quotes", () => {
    expect(splitCsv('a,"b, c",d')).toEqual(["a", "b, c", "d"]);
    expect(splitCsv('"x ""y"""')).toEqual(['x "y"']);
    expect(splitCsv("a;b", ";")).toEqual(["a", "b"]);
  });
});

// trimmed real lines of swisstopo's address directory and BEV's register (2026-12 / 2026-10)
const SWISS = [
  "\uFEFFADR_EGAID;STR_ESID;BDG_EGID;ADR_EDID;STN_LABEL;ADR_NUMBER;BDG_CATEGORY;BDG_NAME;ZIP_LABEL;COM_FOSNR;COM_NAME;COM_CANTON;ADR_STATUS;ADR_OFFICIAL;ADR_MODIFIED;ADR_EASTING;ADR_NORTHING",
  "100265200;10063531;450862;0;Im langen Loh;19;residential;;4054 Basel;2701;Basel;BS;real;true;15.11.2024;2609441.493;1267258.694",
  "100265201;10063531;450863;0;Im langen Loh;21;residential;;4054 Basel;2701;Basel;BS;planned;true;15.11.2024;2609441.493;1267258.694",
  "102435015;10025912;243056020;0;Grellingerstrasse;31.1;non_residential;;4052 Basel;2701;Basel;BS;real;false;23.07.2024;2612677.919;1266615.227",
  "102435016;10025912;243056021;0;Grellingerstrasse;31.2;residential;;4052 Basel;2701;Basel;BS;real;false;23.07.2024;2612677.919;1266615.227",
];
const BEV_HEAD =
  "\uFEFFADRCD;GKZ;OKZ;PLZ;SKZ;ZAEHLSPRENGEL;HAUSNRTEXT;HAUSNRZAHL1;HAUSNRBUCHSTABE1;HAUSNRVERBINDUNG1;HAUSNRZAHL2;HAUSNRBUCHSTABE2;HAUSNRBEREICH;HNR_ADR_ZUSAMMEN;GNRADRESSE;HOFNAME;RW;HW;EPSG;QUELLADRESSE;BESTIMMUNGSART";
const BEV = [
  '"7226068";"10101";"00002";"7000";"000002";"10101020";"";5;"";"";;"";"keine Angabe";"5";0;"";12761.00;300090.18;31256;"G";"Q"',
  '"7226069";"10101";"00002";"7000";"000002";"10101020";"";;"";"";;"";"keine Angabe";"1234/5";1;"";12761.00;300090.18;31256;"G";"Q"',
];
const BEV_TABLES = {
  streets: bevTable(
    '\uFEFFSKZ;STRASSENNAME;STRASSENNAMENZUSATZ;SZUSADRBEST;GKZ;ZUSTELLORT;ZUSTELLORT_ID\n"000002";"Untere Kirchberggasse";"";0;"10101";"Eisenstadt";"15650"\n',
    (r) => r.SKZ ?? "",
    "STRASSENNAME",
  ),
  municipalities: bevTable(
    'GKZ;GEMEINDENAME\n"10101";"Eisenstadt"\n',
    (r) => r.GKZ ?? "",
    "GEMEINDENAME",
  ),
  localities: bevTable(
    'GKZ;OKZ;ORTSNAME\n"10101";"00002";"Kleinhöflein im Burgenland"\n',
    (r) => `${r.GKZ}:${r.OKZ}`,
    "ORTSNAME",
  ),
};

describe("parsers", () => {
  it("reads swisstopo's address directory: real addresses, the postal locality as town", () => {
    const p = swissParser("ch");
    expect(p.line(SWISS[0] ?? "")).toBeUndefined();
    expect(p.line(SWISS[1] ?? "")).toMatchObject({
      c: "ch",
      s: { default: "Im langen Loh" },
      n: "19",
      city: { default: "Basel" },
      pc: "4054",
      src: "ch",
    });
    expect(p.line(SWISS[2] ?? "")).toBeUndefined(); // planned
    expect(p.line(SWISS[3] ?? "")).toBeUndefined(); // a shed's sub-number
    expect(p.line(SWISS[4] ?? "")).toBeUndefined(); // a house's: "31.2" can't be searched
    // any number with a dot, and the town without its post office's number
    for (const n of ["14.1a", "9.A1", "28.", "r1", "n/a", "4,6"]) {
      expect(p.line((SWISS[1] ?? "").replace(";19;", `;${n};`))).toBeUndefined();
    }
    expect(p.line((SWISS[1] ?? "").replace("4054 Basel", "1004 Lausanne 4"))?.city).toEqual({
      default: "Lausanne",
    });
    expect(p.line((SWISS[1] ?? "").replace("4054 Basel", "7031 Laax GR 2"))?.city).toEqual({
      default: "Laax GR",
    });
    const li = swissParser("li", "li");
    li.line(SWISS[0] ?? "");
    expect(li.line(SWISS[1] ?? "")?.c).toBe("li");
  });

  it("gives a bilingual Swiss street its German and French names", () => {
    expect(swissStreet("Orpundstrasse / Route d'Orpond")).toEqual({
      default: "Orpundstrasse / Route d'Orpond",
      de: "Orpundstrasse",
      fr: "Route d'Orpond",
    });
    expect(swissStreet("Rue du Marché / Marktgasse")).toMatchObject({
      de: "Marktgasse",
      fr: "Rue du Marché",
    });
    expect(swissStreet("Im langen Loh")).toEqual({ default: "Im langen Loh" });
    // an abbreviation ending in a dot is still French
    expect(swissStreet("Ch. des Vignes / Rebweg")).toMatchObject({
      de: "Rebweg",
      fr: "Ch. des Vignes",
    });
    expect(swissStreet("Routex / Wegx")).toEqual({ default: "Routex / Wegx" });
    // neither half French: the one with a German street's ending is German
    expect(swissStreet("Höheweg / La Haute-Route")).toMatchObject({
      de: "Höheweg",
      fr: "La Haute-Route",
    });
    // two halves in neither or both languages, or one Italian: left as they are
    expect(swissStreet("Via Cantonale / Kantonsstrasse")).toEqual({
      default: "Via Cantonale / Kantonsstrasse",
    });
  });

  it("takes the place out of BEV's street and district names", () => {
    expect(bevStreet("Welten, Hauptstraße")).toEqual({ street: "Hauptstraße", place: "Welten" });
    expect(bevStreet("Dorfstraße (Drasendorf)")).toEqual({
      street: "Dorfstraße",
      place: "Drasendorf",
    });
    expect(bevStreet("Untere Kirchberggasse")).toEqual({ street: "Untere Kirchberggasse" });
    // the place second, as Wildschönau writes it: the side that names the locality is the place
    expect(bevStreet("Steinweg, Niederau", "Niederau", "Wildschönau")).toEqual({
      street: "Steinweg",
      place: "Niederau",
    });
    expect(bevStreet("Welten, Hauptstraße", "Welten", "Fehring")).toEqual({
      street: "Hauptstraße",
      place: "Welten",
    });
    expect(
      bevStreet("Hauptstraße, Mannersdorf", "Mannersdorf", "Mannersdorf an der Rabnitz"),
    ).toEqual({ street: "Hauptstraße", place: "Mannersdorf" });
    expect(bevStreet("Heide, 2.a Straße", "Heide", "Wiener Neustadt")).toEqual({
      street: "2.a Straße",
      place: "Heide",
    });
    // a comma that is part of the name
    expect(bevStreet("Südostautobahn bei km 27,6")).toEqual({
      street: "Südostautobahn bei km 27,6",
    });
    expect(bevStreet("A9 Pyhrn Autobahn, km 161,")).toEqual({
      street: "A9 Pyhrn Autobahn, km 161,",
    });
    expect(bevStreet("Schulstraße (Feistritz/Dr.,NS)")).toEqual({
      street: "Schulstraße",
      place: "Feistritz/Dr.,NS",
    });
    expect(bevExpand("Fridtjof-Nansen-Str.")).toBe("Fridtjof-Nansen-Straße");
    expect(bevExpand("Anton Dreherg.")).toBe("Anton Drehergasse");
    expect(bevExpand("Robert Stolz-Siedlg.")).toBe("Robert Stolz-Siedlung");
    expect(bevExpand("Feistritz a. Kbg.")).toBe("Feistritz a. Kbg.");
    expect(bevExpand("Kirchweg.")).toBe("Kirchweg.");
    expect(bevExpand("Evang. Kirchenplatz")).toBe("Evang. Kirchenplatz");
    expect(bevExpand("Kleing. Hochau")).toBe("Kleing. Hochau");
    expect(bevLocality("Wien,Donaustadt", "Wien")).toBe("Donaustadt");
    expect(bevLocality("Graz,12.Bez.:Andritz", "Graz")).toBe("Andritz");
    expect(bevLocality("Klagenfurt,05.Bez.:St.Veiter Vorstadt", "Klagenfurt am Wörthersee")).toBe(
      "St.Veiter Vorstadt",
    );
    expect(bevLocality("Kleinhöflein im Burgenland", "Eisenstadt")).toBe(
      "Kleinhöflein im Burgenland",
    );
  });

  it("reads BEV's register with its street, municipality and locality tables", () => {
    const p = bevParser("at", BEV_TABLES);
    expect(p.line(BEV_HEAD)).toBeUndefined();
    const a = p.line(BEV[0] ?? "");
    expect(a).toMatchObject({
      c: "at",
      s: { default: "Untere Kirchberggasse" },
      n: "5",
      city: { default: "Eisenstadt" },
      pc: "7000",
      loc: "Kleinhöflein im Burgenland",
    });
    expect(a?.lon).toBeCloseTo(16.50263, 4);
    expect(a?.lat).toBeCloseTo(47.83936, 4);
    expect(p.line(BEV[1] ?? "")).toBeUndefined(); // a parcel number, no house number

    // one municipality's two streets of the same name: the register's qualifier tells them apart
    const qualified = bevParser("at", {
      ...BEV_TABLES,
      qualifiers: bevTable(
        'SKZ;STRASSENNAME;STRASSENNAMENZUSATZ;SZUSADRBEST;GKZ\n"000002";"Untere Kirchberggasse";"Eisenstadt-Oberberg";1;"10101"\n"000003";"Hauptstraße";"Grünland";0;"10101"\n',
        (r) => (r.SZUSADRBEST === "1" ? (r.SKZ ?? "") : ""),
        "STRASSENNAMENZUSATZ",
      ),
    });
    qualified.line(BEV_HEAD);
    expect(qualified.line(BEV[0] ?? "")?.loc).toBe("Oberberg");
    // a qualifier that only repeats the municipality is no place; "Katastralgemeinde" goes
    const qualifier = (q: string) => {
      const p = bevParser("at", {
        ...BEV_TABLES,
        qualifiers: new Map([["000002", q]]),
      });
      p.line(BEV_HEAD);
      return p.line(BEV[0] ?? "")?.loc;
    };
    expect(qualifier("Eisenstadt-Eisenstadt")).toBe("Kleinhöflein im Burgenland");
    expect(qualifier("Katastralgemeinde Leopoldstadt")).toBe("Leopoldstadt");
  });

  it("reads HK-DE lines", () => {
    const bw = hkDeParser("de-bw").line(HK_BW);
    expect(bw).toMatchObject({
      c: "de",
      s: { default: "In den Essiggärten" },
      n: "13",
      city: { default: "Kieselbronn" },
    });
    expect(bw?.lon).toBeCloseTo(8.7507, 3);
    expect(bw?.lat).toBeCloseTo(48.9353, 3);
    expect(bw?.pc).toBeUndefined();
    const sn = hkDeParser("de-sn").line(HK_SN);
    expect(sn).toMatchObject({ city: { default: "Chemnitz" }, pc: "09111", loc: "Zentrum" });
    expect(sn?.lon).toBeCloseTo(12.93, 2);
    const be = hkDeParser("de-be", { cityFromState: "Berlin" }).line(HK_BE);
    expect(be).toMatchObject({ city: { default: "Berlin" }, loc: "Friedrichshain" });
    expect(hkDeParser("de-nw").line(HK_NW)?.s.default).toBe("Ückendorfer Straße");
  });

  it("skips headers, approximate points and pseudo numbers", () => {
    const p = hkDeParser("de-bw");
    expect(p.line(HK_BW.split(";").slice(0, 20).join(";").replace(/^N/, "nba"))).toBeUndefined();
    expect(p.line(HK_BW.replace(";A;08;", ";R;08;"))).toBeUndefined();
    expect(p.line(HK_BW.replace(";A;08;", ";C;08;"))).toBeUndefined();
    expect(p.line(HK_BW.replace(";In den Essiggärten;", ";Pseudostraße;"))).toBeUndefined();
    expect(
      p.line(HK_BW.replace(";In den Essiggärten;13;", ";In den Essiggärten;17656687;")),
    ).toBeUndefined();
  });

  it("reads Luxembourg's addresses", () => {
    const p = luParser();
    expect(p.line(LU[0] ?? "")).toBeUndefined();
    expect(p.line(LU[1] ?? "")).toEqual({
      c: "lu",
      s: { default: "Kaesfurterstrooss" },
      n: "20",
      city: { default: "Hupperdange" },
      lon: 6.0629409,
      lat: 50.094894,
      src: "lu",
      pc: "9755",
      loc: "Clervaux",
    });
  });

  it("reads BeST addresses in the region's language, current ones only", () => {
    const p = bestParser("be");
    expect(p.line(BEST[0] ?? "")).toBeUndefined();
    expect(p.line(BEST[1] ?? "")).toMatchObject({
      s: { default: "Goorbaan" },
      n: "59",
      city: { default: "Herselt" },
      pc: "2230",
      loc: "Ramsel",
    });
    expect(p.line(BEST[2] ?? "")).toMatchObject({
      s: { default: "Chaussée d'Alsemberg" },
      city: { default: "Braine-l'Alleud", nl: "Eigenbrakel" },
    });
    expect(p.line(BEST[3] ?? "")).toBeUndefined();
  });
});

describe("coverage rules", () => {
  it("compares names and numbers loosely", () => {
    expect(fold("Hauptstraße")).toBe(fold("Hauptstrasse"));
    expect(fold("Rue Saint-Jean")).toBe("rue saint jean");
    expect(normHn("12 A")).toBe(normHn("12a"));
  });

  it("asks for street, number and town", () => {
    const a = hkDeParser("de-bw").line(HK_BW);
    expect(a && queryText(a)).toBe("In den Essiggärten 13 Kieselbronn");
  });
});
