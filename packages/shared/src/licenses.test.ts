import { describe, expect, it } from "vitest";
import { licenseParts, licenseUrl } from "./licenses.ts";

const BY4 = "https://creativecommons.org/licenses/by/4.0/";

describe("licenseParts", () => {
  it("links the licence in an attribution line", () => {
    expect(licenseParts("Bundesnetzagentur (CC BY 4.0)")).toEqual([
      "Bundesnetzagentur (",
      { text: "CC BY 4.0", url: BY4 },
      ")",
    ]);
  });

  it("links both Madrid registers and their licence", () => {
    for (const [title, dataset] of [
      ["Fuentes de agua para beber", "300051-0-fuentes"],
      ["Aseos públicos fijos con publicidad", "300103-0-aseos-publicos-operativos"],
    ]) {
      expect(
        licenseParts(
          `Ayuntamiento de Madrid (${title}, datos filtrados y convertidos, CC BY 4.0) · 2026-12-28`,
        ),
      ).toEqual([
        "Ayuntamiento de Madrid (",
        { text: title, url: `https://datos.madrid.es/dataset/${dataset}/information` },
        ", datos filtrados y convertidos, ",
        { text: "CC BY 4.0", url: BY4 },
        ") · 2026-12-28",
      ]);
    }
  });

  it("knows the fuel prices' licences", () => {
    expect(licenseUrl("etalab-2.0")).toBe(licenseUrl("Licence Ouverte 2.0"));
    expect(licenseUrl("MIT")).toBe("https://opensource.org/license/mit");
    expect(licenseUrl("CeCarburant")).toBe("https://cecarburant.ro");
    expect(licenseUrl("www.cyfuel.online")).toBe("https://www.cyfuel.online/data/prices.json");
    expect(licenseUrl("Licence Ouverte 2.0")).toBe(
      "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
    );
    // (an older text)
    const v1 = "https://www.etalab.gouv.fr/wp-content/uploads/2014/05/Licence_Ouverte.pdf";
    expect(licenseUrl("Licence Ouverte 1.0")).toBe(v1);
    expect(licenseParts("JCDecaux (Licence Ouverte 1.0)")[1]).toEqual({
      text: "Licence Ouverte 1.0",
      url: v1,
    });
    expect(licenseUrl("IODL 2.0")).toBe("https://www.dati.gov.it/iodl/2.0/");
  });

  it("knows Romania's open licence, and doesn't take it for the UK's", () => {
    const url = "https://data.gov.ro/base/images/logoinst/OGL-ROU-1.0.pdf";
    expect(licenseUrl("OGL-ROU-1.0")).toBe(url);
    expect(licenseParts("Informatică Feroviară (OGL-ROU-1.0)")).toEqual([
      "Informatică Feroviară (",
      { text: "OGL-ROU-1.0", url },
      ")",
    ]);
    expect(licenseUrl("OGL-ROU-1.0.1")).toBeUndefined();
  });

  it("knows the Catalan government's licence", () => {
    const url = "https://web.gencat.cat/ca/generalitat/dades-indicadors/dades-obertes/llicencies";
    expect(licenseUrl("Llicència oberta d'ús d'informació - Catalunya")).toBe(url);
    expect(licenseUrl("Llicència oberta d’ús d’informació – Catalunya")).toBe(url);
  });

  it("links each of several licences", () => {
    expect(licenseParts("via MobiData BW (DL-DE-BY-2.0, CC BY 4.0, CC0)")).toEqual([
      "via MobiData BW (",
      { text: "DL-DE-BY-2.0", url: "https://www.govdata.de/dl-de/by-2-0" },
      ", ",
      { text: "CC BY 4.0", url: BY4 },
      ", ",
      { text: "CC0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
      ")",
    ]);
  });

  it("knows the spellings the feeds and Commons use", () => {
    const urls = (text: string) =>
      licenseParts(text).flatMap((p) => (typeof p === "string" ? [] : [[p.text, p.url]]));
    const austria = "Datenquelle: Land Oberösterreich - data.ooe.gv.at";
    const basel = "Amt für Umwelt und Energie Basel-Stadt";
    expect(urls(`${austria}, ${basel} (CC BY 4.0)`)).toEqual([
      [austria, "https://www.data.gv.at/katalog/datasets/505a4929-6fb4-4dea-b7ea-048b5789ae29"],
      [basel, "https://data.bs.ch/explore/?q=Luftqualit%C3%A4t%20Station"],
      ["CC BY 4.0", BY4],
    ]);
    expect(urls("© Jane · CC BY-SA 3.0 de · Wikimedia Commons")).toEqual([
      ["CC BY-SA 3.0 de", "https://creativecommons.org/licenses/by-sa/3.0/de/"],
    ]);
    expect(urls("CC BY-SA 3.0 igo")).toEqual([
      ["CC BY-SA 3.0 igo", "https://creativecommons.org/licenses/by-sa/3.0/igo/"],
    ]);
    expect(urls("Tper (CC BY 3.0 IT)")).toEqual([
      ["CC BY 3.0 IT", "https://creativecommons.org/licenses/by/3.0/it/"],
    ]);
    expect(urls("CC BY-SA 2.5 nl")).toEqual([
      ["CC BY-SA 2.5 nl", "https://creativecommons.org/licenses/by-sa/2.5/nl/"],
    ]);
    expect(urls("Creative Commons Namensnennung - 4.0 International (CC-BY 4.0)")).toEqual([
      ["CC-BY 4.0", BY4],
    ]);
    expect(urls("CC 0 1.0")).toEqual([
      ["CC 0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"],
    ]);
    expect(urls("dl-de/by-2-0")).toEqual([["dl-de/by-2-0", "https://www.govdata.de/dl-de/by-2-0"]]);
    expect(urls("Datenlizenz Deutschland – Namensnennung – 2.0")[0]?.[1]).toBe(
      "https://www.govdata.de/dl-de/by-2-0",
    );
    expect(urls("dl-de/zero-2-0")[0]?.[1]).toBe("https://www.govdata.de/dl-de/zero-2-0");
    expect(urls("Naolib (Licence Ouverte 2.0) · DfT (OGL 3.0) · Entur (NLOD 2.0)")).toEqual([
      [
        "Licence Ouverte 2.0",
        "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
      ],
      ["OGL 3.0", "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/"],
      ["NLOD 2.0", "https://data.norge.no/nlod/en/2.0"],
    ]);
    expect(urls("Mobiliteitsbedrijf Gent (Modellicentie Gratis Hergebruik)")).toEqual([
      [
        "Modellicentie Gratis Hergebruik",
        "https://data.vlaanderen.be/id/licentie/modellicentie-gratis-hergebruik/v1.0",
      ],
    ]);
    expect(
      urls('Bundesamt für Energie BFE, "Ladestationen für Elektroautos" (Opendata BY ASK)'),
    ).toEqual([
      [
        "Ladestationen für Elektroautos",
        "https://opendata.swiss/de/dataset/ladestationen-fuer-elektroautos",
      ],
      ["Opendata BY ASK", "https://opendata.swiss/en/terms-of-use#terms_by_ask"],
    ]);
    expect(
      urls(
        "Velospot / Swiss Federal Office of Energy, “Locations and availability of shared mobility services in real time” (Opendata BY)",
      ),
    ).toEqual([
      [
        "Locations and availability of shared mobility services in real time",
        "https://opendata.swiss/en/dataset/standorte-und-verfugbarkeit-von-shared-mobility-angeboten",
      ],
      ["Opendata BY", "https://opendata.swiss/en/terms-of-use#terms_by"],
    ]);
    expect(urls("Fintraffic / digitraffic.fi (CC BY 4.0), modified")).toEqual([
      ["digitraffic.fi", "https://www.digitraffic.fi/en/"],
      ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
    ]);
    expect(urls("Open Government Licence v3.0.")[0]?.[1]).toBe(
      "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    );
    expect(urls("Via Lietuva / ev.vialietuva.lt (CC BY 4.0), modified")[0]).toEqual([
      "ev.vialietuva.lt",
      "https://ev.vialietuva.lt/en/data-provision",
    ]);
  });

  it("links MeteoAlarm's site, as its terms ask", () => {
    expect(licenseParts("Please refer to www.meteoalarm.org.")).toEqual([
      "Please refer to ",
      { text: "www.meteoalarm.org", url: "https://meteoalarm.org/en/live/" },
      ".",
    ]);
  });

  it("knows the aerial photos' national licences", () => {
    expect(licenseParts("BD ORTHO® © IGN 2026 (Licence Ouverte 2.0)")).toEqual([
      "BD ORTHO® © IGN 2026 (",
      {
        text: "Licence Ouverte 2.0",
        url: "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
      },
      ")",
    ]);
    expect(licenseUrl("Estonian open data licence")).toBe(
      "https://geoportaal.maaruum.ee/opendata-licence",
    );
    expect(licenseParts("Umhvørvisstovan: Myndakort, webservice (Føroyakort terms)")[1]).toEqual({
      text: "Føroyakort terms",
      url: "https://www.foroyakort.fo/um-foeroyakort/terms-and-conditions-in-english",
    });
  });

  it("knows the address registers' licences", () => {
    const url =
      "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf";
    for (const name of ["Licence Ouverte 2.0", "Licence Ouverte / Open Licence version 2.0"])
      expect(licenseParts(`adresse.data.gouv.fr (${name})`)[1]).toEqual({ text: name, url });
    expect(licenseUrl("Otvorena dozvola")).toBe("https://data.gov.hr/otvorena-dozvola");
  });

  it("knows the licences of Serbia's, Iceland's, Madrid's and Warsaw's timetables", () => {
    expect(licenseUrl("Licence Mobilités")).toBe("https://cloud.fabmob.io/s/CJCEzKosfqqNBEx");
    expect(licenseUrl("CRTM open data")).toBe("https://www.crtm.es/licencia-de-uso");
    expect(licenseUrl("Koleje Małopolskie open data")).toBe(
      "https://bip.malopolska.pl/malopolskiekoleje,p,YWN0aXZlOjI5MzQxNjc.html",
    );
    expect(licenseUrl("MZK-Pabianice open data")).toBe(
      "https://komunikacjapabianice.pl/dokumenty/otwarte-dane-rozkladowe-gtfs/",
    );
    expect(licenseUrl("ZIM Słupsk open data")).toBe("https://zimslupsk.pl/otwarte-dane.html");
    expect(licenseUrl("MZK Zielona Góra open data")).toBe(
      "https://www.mzk.zgora.pl/dla-deweloperow",
    );
    expect(licenseUrl("AMB open data")).toBe(
      "https://www.amb.cat/s/web/area-metropolitana/dades-obertes/condicions-d-us.html",
    );
    expect(licenseUrl("POLREGIO open data")).toBe("https://polregio.pl/pl/bip/rozklad-jazdy/");
    expect(licenseUrl("ZTM open data")).toBe(
      "https://www.ztm.waw.pl/pliki-do-pobrania/dane-rozkladowe/",
    );
    expect(licenseUrl("SODL")).toBe("https://data.gov.rs/sr/terms/");
    expect(licenseUrl("Strætó open data")).toBe("https://www.straeto.is/en/open-data");
  });

  it("knows the Overture places' licences", () => {
    expect(licenseParts("Overture Maps Foundation, Foursquare (Apache-2.0)")).toEqual([
      "Overture Maps Foundation, Foursquare (",
      { text: "Apache-2.0", url: "https://www.apache.org/licenses/LICENSE-2.0" },
      ")",
    ]);
    expect(licenseUrl("Apache License, Version 2.0")).toBe(
      "https://www.apache.org/licenses/LICENSE-2.0",
    );
    expect(licenseUrl("CDLA-Permissive-2.0")).toBe("https://cdla.dev/permissive-2-0/");
    expect(licenseUrl("ODbL")).toBe("https://opendatacommons.org/licenses/odbl/1-0/");
    expect(licenseUrl("Licence Ouverte 2.0")).toBe(
      "https://www.etalab.gouv.fr/wp-content/uploads/2017/04/ETALAB-Licence-Ouverte-v2.0.pdf",
    );
    expect(licenseUrl("ODbL 1.0")).toBe("https://opendatacommons.org/licenses/odbl/1-0/");
    expect(licenseParts("That selection is under the ODbL.")).toEqual([
      "That selection is under the ",
      { text: "ODbL", url: "https://opendatacommons.org/licenses/odbl/1-0/" },
      ".",
    ]);
    expect(licenseParts("Apache-2.01")).toEqual(["Apache-2.01"]);
  });

  it("leaves a word after the version out of the licence", () => {
    // "or" is no ported licence, and 4.0 has no ported versions at all
    expect(licenseParts("CC BY-SA 3.0 or GFDL")).toEqual([
      { text: "CC BY-SA 3.0", url: "https://creativecommons.org/licenses/by-sa/3.0/" },
      " or GFDL",
    ]);
    expect(licenseParts("CC BY 4.0 de")).toEqual([{ text: "CC BY 4.0", url: BY4 }, " de"]);
  });

  it("doesn't link what it doesn't know", () => {
    expect(licenseParts("Public domain")).toEqual(["Public domain"]);
    expect(licenseParts("CC BY-NC 4.0")).toEqual(["CC BY-NC 4.0"]);
    expect(licenseParts("CC BY 5.0")).toEqual(["CC BY 5.0"]);
    expect(licenseParts("")).toEqual([""]);
  });
});

describe("licenseUrl", () => {
  it("is the URL of a text that is one licence", () => {
    expect(licenseUrl(" CC BY 4.0 ")).toBe(BY4);
    expect(licenseUrl("Deutscher Wetterdienst (CC BY 4.0)")).toBeUndefined();
    expect(licenseUrl("GFDL")).toBeUndefined();
  });
});
