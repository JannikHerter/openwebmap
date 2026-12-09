import { describe, expect, it } from "vitest";
import { fold, normHn, queryText } from "./coverage.ts";
import {
  bestParser,
  expandStreet,
  hkDeParser,
  houseNumber,
  luParser,
  municipalityName,
  splitCsv,
  stripQualifier,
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

describe("parsers", () => {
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
