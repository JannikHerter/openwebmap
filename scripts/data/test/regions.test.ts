import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  countriesFile,
  offlineCountries,
} from "../../../apps/android/scripts/offline-countries.ts";
import { parseRegion } from "../../../packages/shared/src/served-region.ts";
import {
  type Box,
  countryTable,
  coveredByHand,
  handMade,
  offlineRegions,
} from "../offline-areas.ts";

const REGIONS = join(import.meta.dirname, "../regions.sh");
/** What the scripts get from regions.sh, for another set of countries than ours. */
function region(countries?: string) {
  const text = execFileSync(
    "bash",
    [
      "-euc",
      `source "$1"; printf '%s\\n' "\${COUNTRY_CODES[*]}" "\${COUNTRY_RELATIONS[*]}" \\
       "\${GEOFABRIK_EXTRACTS[*]}" "\${PHOTON_COUNTRIES[*]}" "\${OVERTURE_COUNTRIES[*]}" \\
       "$TILES_BBOX" "$ROAD_ROUTE_LIMIT_M" "$TILES_ISLANDS"`,
      "bash",
      REGIONS,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, OWM_COUNTRIES: countries ?? "" },
    },
  );
  const [codes, relations, extracts, dumps, overture, box, limit, islands] = text.split("\n");
  return { codes, relations, extracts, dumps, overture, box, limit: Number(limit), islands };
}

const FIRST_SEVEN = "de nl be lu at ch li";
const table = countryTable();
const holds = (a: Box, b: Box) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];

describe("regions.sh", () => {
  it("gives the first seven countries the inputs, box and limit they always had", () => {
    expect(region(FIRST_SEVEN)).toEqual({
      codes: "de nl be lu at ch li",
      relations: "51477 2323309 52411 2171347 16239 51701 1155955",
      extracts:
        "europe/germany europe/netherlands europe/belgium europe/luxembourg europe/austria europe/switzerland europe/liechtenstein",
      dumps:
        "europe/germany europe/netherlands europe/belgium europe/luxemburg europe/austria europe/switzerland-liechtenstein",
      overture: "DE NL BE LU AT CH LI",
      box: "2.5,45.8,17.2,55.1",
      limit: 5_000_000,
      islands: "",
    });
  });

  it("closes ferries between served countries only, and refuses a pair it doesn't know", () => {
    const closed = (countries: string, pairs?: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, OWM_COUNTRIES: countries };
      if (pairs === undefined) delete env.CLOSED_FERRIES;
      else env.CLOSED_FERRIES = pairs;
      const print = `source "$1"; echo "\${CLOSED_FERRY_PAIRS[*]}|\${CLOSED_FERRY_EXTRACTS[*]}"`;
      const r = spawnSync("bash", ["-euc", print, "bash", REGIONS], { encoding: "utf8", env });
      return r.status === 0 ? r.stdout.trim() : r.stderr.trim();
    };
    expect(closed("gr cy")).toBe("|");
    expect(closed("gr cy tr")).toBe("cy-tr|europe/cyprus europe/turkey");
    expect(closed("gr cy tr", "")).toBe("|");
    for (const wrong of ["cytr", "CY-TR", "cy,tr", "cy-xx", "cy-cy"])
      expect(closed("gr cy tr", wrong)).toContain(`no pair of countries in "${wrong}"`);
  });

  it("closes areas and borders of served countries only, and refuses what it can't read", () => {
    const closed = (countries: string, env: Record<string, string> = {}) => {
      const print = `source "$1"; echo "\${CLOSED_LINES[*]}|$CLOSED_STAMP"`;
      const { CLOSED_AREAS: _a, CLOSED_BORDERS: _b, ...rest } = process.env;
      const r = spawnSync("bash", ["-euc", print, "bash", REGIONS], {
        encoding: "utf8",
        env: { ...rest, OWM_COUNTRIES: countries, ...env },
      });
      return r.status === 0 ? r.stdout.trim() : r.stderr.trim();
    };
    expect(closed("gr cy")).toBe("|");
    // today's countries: the ferries between Türkiye and Cyprus, and the lines of Georgia and Armenia
    const lines = "ge:2 am-az:3:trunk:1 am-tr:0";
    expect(closed("")).toBe(`${lines}|cy-tr ${lines}`);
    expect(closed("cy tr ge")).toBe("ge:2|cy-tr ge:2");
    expect(closed("cy tr ge", { CLOSED_AREAS: "" })).toBe("|cy-tr");
    expect(closed("ge am")).toBe(`${lines}|${lines}`);
    const borders = "tr-ge:0 ge-ru:0:trunk:0";
    expect(closed("ge", { CLOSED_BORDERS: borders })).toBe(
      "ge:2 ge-ru:0:trunk:0|ge:2 ge-ru:0:trunk:0",
    );
    for (const CLOSED_AREAS of ["ge", "ge:0", "ge-ru:0", "xx:1", "GE:2"])
      expect(closed("ge", { CLOSED_AREAS })).toContain(`CLOSED_AREAS can't be "${CLOSED_AREAS}"`);
    for (const CLOSED_BORDERS of ["ge-ru", "ge:1", "xx-ge:0"])
      expect(closed("ge", { CLOSED_BORDERS })).toContain(
        `CLOSED_BORDERS can't be "${CLOSED_BORDERS}"`,
      );
  });

  it("takes a country more from its line alone: inputs and box follow", () => {
    const more = region("de nl be lu at ch li fr mc cz");
    expect(more.box).toBe("-5.2,41.3,18.9,55.1");
    expect(more.relations).toMatch(/ 1155955 2202162 1124039 51684$/);
    // France's dump has Monaco, its extract doesn't
    expect(more.extracts).toMatch(/ europe\/france europe\/monaco europe\/czech-republic$/);
    expect(more.dumps).toMatch(/ europe\/france-monacco europe\/czech-republic$/);
  });

  it("can serve all of Europe, each shared extract and dump once", () => {
    const all = region("all");
    const lists = [all.codes, all.relations, all.extracts, all.dumps].map(
      (l) => l?.split(" ") ?? [],
    );
    for (const list of lists) expect(new Set(list).size).toBe(list.length);
    expect(lists.map((l) => l.length)).toEqual([53, 53, 50, 42]);
    expect(all.box).toBe("-24.6,34.5,46.8,71.2");
  });

  it("gives islands far from the rest their own boxes and extracts, all with every zoom", () => {
    const CANARIES = "-18.2,27.6,-13.3,29.5";
    const spain = region("es pt");
    // the box stays the mainland's: one around everything would be half ocean
    expect(spain.box).toBe("-9.6,35.2,4.4,43.9");
    expect(spain.islands).toBe(`${CANARIES};-31.3,36.9,-24.7,39.8;-17.3,30.0,-15.8,33.2`);
    expect(spain.extracts).toBe("europe/spain africa/canary-islands europe/portugal");
    const run = (print: string, env: Record<string, string>) =>
      execFileSync("bash", ["-euc", `source "$1"; ${print}`, "bash", REGIONS], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      }).trim();
    expect(run('echo "$COARSE_OUTSIDE"', { OWM_COUNTRIES: "es tr" })).toBe(
      `10:-9.4,35.2,4.4,43.9;25.1,35.3,45.4,42.7;${CANARIES}`,
    );
    // another box than the countries' own is wanted alone
    expect(run('echo "$TILES_BOXES"', { OWM_COUNTRIES: "es", REGION_BBOX: "1,2,3,4" })).toBe(
      "1,2,3,4",
    );
    // a published build has the islands it was made with, or none
    const boxes = 'echo "$TILES_BOXES|$COARSE_OUTSIDE"';
    const own = "-9.4,35.2,44.9,43.9";
    const whole = "10:-9.4,35.2,4.4,43.9;25.1,35.3,45.4,42.7";
    for (const REGION_BBOX of ["", own]) {
      const env = { OWM_COUNTRIES: "es tr", REGION_BBOX };
      expect(run(boxes, { ...env, REGION_ISLANDS: "" })).toBe(`${own}|${whole}`);
      expect(run(boxes, { ...env, REGION_ISLANDS: "1,2,3,4" })).toBe(
        `${own};1,2,3,4|${whole};1,2,3,4`,
      );
    }
    // and only the offline regions that are on its map
    const offline = (env: Record<string, string>) =>
      run('offline_regions "$(dirname "$1")/offline-regions.tsv" | cut -f1', env).split("\n");
    const today = offline({ OWM_COUNTRIES: "es" });
    const mainland = offline({ OWM_COUNTRIES: "es", REGION_ISLANDS: "" });
    expect(mainland).toEqual(today.filter((id) => id !== "canarias"));
    expect(mainland).toHaveLength(today.length - 1);
    // one box goes to pmtiles as it is, several as an outline
    expect(run("tiles_area", { OWM_COUNTRIES: "de", DATA: "/nowhere" })).toBe(
      "--bbox=5.8,47.2,15.1,55.1",
    );
  });

  it("writes the file the apps read, which the apps take as it is", () => {
    for (const countries of ["", "de nl be lu at ch li fr mc cz", "all"]) {
      const text = execFileSync(
        "bash",
        ["-euc", 'source "$1"; region_json 20261208', "bash", REGIONS],
        { encoding: "utf8", env: { ...process.env, OWM_COUNTRIES: countries } },
      );
      const json: unknown = JSON.parse(text);
      const { codes, box, limit, islands } = region(countries);
      expect(json).toMatchObject({ format: 1, version: "20261208" });
      expect(parseRegion(json)).toEqual({
        countries: codes?.split(" "),
        bounds: box?.split(",").map(Number),
        islands: islands ? islands.split(";").map((b) => b.split(",").map(Number)) : [],
        roadLimitM: limit,
        tiles: {},
      });
    }
  });

  it("imports the timetables of its own list only, and only of served countries", () => {
    const timetables = (env: Record<string, string>) =>
      execFileSync("bash", ["-euc", 'source "$1"; echo "$TRANSIT_COUNTRIES"', "bash", REGIONS], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ...env },
      })
        .trim()
        // (the coaches across borders, which aren't a country's)
        .replace(/ eu\b/, "");
    const today = timetables({}).split(" ");
    expect(region().codes?.split(" ")).toEqual(expect.arrayContaining(today));
    expect(timetables({ OWM_COUNTRIES: `${FIRST_SEVEN} tr` })).toBe(FIRST_SEVEN);
    expect(timetables({ OWM_COUNTRIES: "lu" })).toBe("lu");
    expect(timetables({ TRANSIT_COUNTRIES: "fr mc" })).toBe("fr mc");
  });

  it("leaves deep tiles out only in what a country at the edge adds to the others' box", () => {
    const coarse = (countries: string, env: Record<string, string> = {}) =>
      execFileSync("bash", ["-euc", 'source "$1"; echo "$COARSE_OUTSIDE"', "bash", REGIONS], {
        encoding: "utf8",
        env: { ...process.env, OWM_COUNTRIES: countries, ...env },
      }).trim();
    // today's countries: the box of the 48 before Türkiye stays whole
    expect(coarse("")).toBe(
      `10:-24.6,34.5,34.7,71.2;42.9,38.3,47.2,41.9;39.4,40.5,47.3,44.1;25.1,35.3,45.4,42.7;${region().islands}`,
    );
    // without it, alone, and with others around it
    for (const set of [FIRST_SEVEN, "tr", "tr ge am"]) expect(coarse(set), set).toBe("");
    expect(coarse("de gr tr")).toBe("10:5.8,34.7,29.7,55.1;25.1,35.3,45.4,42.7");
    // each country at the edge keeps its own box whole
    expect(coarse("de gr tr ge am")).toBe(
      "10:5.8,34.7,29.7,55.1;25.1,35.3,45.4,42.7;39.4,40.5,47.3,44.1;42.9,38.3,47.2,41.9",
    );
    expect(coarse("tr gr de")).toBe(coarse("de gr tr"));
    // region-update.sh always names the box of the release: the countries' own
    expect(coarse("de tr", { REGION_BBOX: region("de tr").box ?? "" })).toMatch(/^10:/);
    expect(coarse("de tr", { REGION_BBOX: "5,35,45,56" })).toBe("");
    expect(coarse("de tr", { TILES_REGION: "outline.geojson" })).toBe("");
    expect(coarse("de tr", { COARSE_AROUND: "" })).toBe("");
    expect(coarse("de gr", { COARSE_AROUND: "\ngr\n" })).toMatch(/^10:5.8,47.2,15.1,55.1;18.8/);
  });

  it("stops a build on a country that is unknown, listed twice or missing", () => {
    for (const [countries, message] of [
      ["de xx", "not in EUROPE_TABLE: xx"],
      ["de nl de", "listed twice: de"],
      [" ", "no country"],
    ]) {
      const run = spawnSync("bash", ["-ec", `source "${REGIONS}"; echo built`], {
        env: { ...process.env, OWM_COUNTRIES: countries },
        encoding: "utf8",
      });
      expect(run.stderr).toContain(message);
      expect(run.stdout).toBe("");
      expect(run.status).not.toBe(0);
    }
  });

  it("has plausible rows", () => {
    expect(table.map((c) => c.code)).toEqual(table.map((c) => c.code).toSorted());
    // (Geofabrik's ids have no folder: offline-areas.ts looks for them in its index)
    for (const { extract } of table) expect(extract).toMatch(/^[a-z-]+$/);
    for (const { code, box, islands } of table) {
      const [w, s, e, n] = box;
      expect([code, w < e && s < n && holds([-25, 34, 47, 72], box)]).toEqual([code, true]);
      for (const [w, s, e, n] of islands) expect([code, w < e && s < n]).toEqual([code, true]);
    }
  });
});

describe("offline-regions.tsv", () => {
  const rows = offlineRegions();

  it("keeps the Android country downloads in sync with the region table", () => {
    expect(readFileSync(countriesFile, "utf8")).toBe(offlineCountries());
  });

  it("offers every country, a small one whole", () => {
    for (const { code, box, islands } of table) {
      const own = rows.filter((r) => r.countries.includes(code));
      expect([code, own.length > 0]).toEqual([code, true]);
      const whole = own.find((r) => r.whole?.includes(code));
      if (whole) expect([code, holds(whole.box, box)]).toEqual([code, true]);
      // islands far from the rest are a download of their own
      for (const island of islands)
        expect([code, own.some((r) => holds(r.box, island))]).toEqual([code, true]);
    }
  });

  it("a hand-made row for its islands leaves the country's other rows to be generated", () => {
    const covered = coveredByHand(table, handMade());
    for (const { code, islands } of table)
      if (islands.length) expect([code, covered.has(code)]).toEqual([code, false]);
    for (const code of ["de", "nl", "li", "ie"])
      expect([code, covered.has(code)]).toEqual([code, true]);
  });

  it("has valid ids, once each, and boxes on the 0.1° grid", () => {
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    for (const { id, box, countries } of rows) {
      expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
      expect([id, box.every((v) => Number(v.toFixed(1)) === v)]).toEqual([id, true]);
      expect(box[0] < box[2] && box[1] < box[3]).toBe(true);
      for (const code of countries) expect(table.some((c) => c.code === code)).toBe(true);
    }
  });

  it("keeps the regions phones have: ids and boxes of the first seven countries", () => {
    const ours = new Set(FIRST_SEVEN.split(" "));
    const served = rows.filter((r) => r.countries.some((c) => ours.has(c)));
    expect(served).toEqual(handMade().filter((r) => r.countries.some((c) => ours.has(c))));
    expect(served.map((r) => r.id)).toEqual([
      "baden-wuerttemberg",
      "bayern",
      "berlin-brandenburg",
      "hessen",
      "mecklenburg-vorpommern",
      "niedersachsen-bremen",
      "nordrhein-westfalen",
      "rheinland-pfalz-saarland",
      "sachsen",
      "sachsen-anhalt",
      "schleswig-holstein-hamburg",
      "thueringen",
      "nederland",
      "belgie",
      "luxembourg",
      "oesterreich",
      "schweiz-liechtenstein",
    ]);
  });
});
