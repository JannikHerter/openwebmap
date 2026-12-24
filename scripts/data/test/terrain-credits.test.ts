import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  files,
  licence,
  listItems,
  PAGES,
  SOURCES,
  type Source,
  withList,
} from "../terrain-credits.ts";

const sources = JSON.parse(readFileSync(SOURCES, "utf8")) as Source[];
const source = (change: Partial<Source>): Source => ({
  source: "xx",
  name: "DTM",
  producer: "Survey",
  license: "CC BY 4.0",
  website: "https://example.org/dtm",
  resolution: 1,
  ...change,
});
const name = (license: string) => licence({ source: "xx", license }).name;

describe("terrain-credits.ts", () => {
  it("has written the legal pages and the docs from terrain-sources.json", () => {
    // else: node scripts/data/terrain-credits.ts
    for (const { path, text } of files(sources)) expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("the legal pages have the notices Copernicus asks for, in every language", () => {
    for (const path of PAGES) {
      const page = readFileSync(path, "utf8");
      expect(page, path).toContain('<h2 id="terrain">');
      expect(page, path).toContain(
        "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved",
      );
      // the sentence on liability, translated
      expect(page.split("WorldDEM-30").length, path).toBe(3);
    }
  });

  it("knows a licence however Mapterhorn writes it", () => {
    for (const text of [
      "CC BY 4.0",
      "CC-BY-4.0: Land Kärnten - data.gv.at",
      "Creative Commons Namensnennung 4.0 International (CC BY 4.0)",
      "Attribution 4.0 International (CC BY 4.0)",
      "CC BY Creative Commons Attribution („uvedenie autora“) 4.0",
    ])
      expect(name(text)).toBe("CC BY 4.0");
    expect(name("CC BY 2.5")).toBe("CC BY 2.5");
    expect(name("Creative Commons CCZero")).toBe("CC0 1.0");
    expect(licence({ source: "derlp", license: "DL-DE->BY-2.0" }).url).toBe(
      "https://www.govdata.de/dl-de/by-2-0",
    );
    // one we have no page for: Mapterhorn's copy
    expect(licence({ source: "ro", license: "OGL-ROU-1.0" })).toEqual({
      name: "OGL-ROU-1.0",
      url: "https://github.com/mapterhorn/mapterhorn/blob/main/source-catalog/ro/LICENSE.pdf",
    });
  });

  it("stops at a licence that asks for more than a credit", () => {
    for (const license of ["CC BY-NC 4.0", "CC-BY-SA-4.0", "Attribution-NoDerivatives 4.0"])
      expect(() => name(license)).toThrow(license);
  });

  it("names a publisher once with all its datasets, and Mapterhorn's texts can't be HTML", () => {
    const list = listItems([
      source({}),
      source({ license: "CC-BY-4.0", name: "DTM <b>2</b>", website: "https://example.org/?a&b" }),
      source({ source: "glo30" }),
    ]);
    expect(list.trim()).toBe(
      '<li>Survey: <a href="https://example.org/dtm">DTM</a>; ' +
        '<a href="https://example.org/?a&amp;b">DTM &lt;b&gt;2&lt;/b&gt;</a> ' +
        '(<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>)</li>',
    );
    expect(() => listItems([source({ website: "javascript:alert(1)" })])).toThrow("web address");
  });

  it("refuses a page without the place for the list", () => {
    expect(() => withList("<ul></ul>", "")).toThrow("missing");
  });
});
