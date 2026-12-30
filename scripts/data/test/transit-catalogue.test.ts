// Checks that depend on the actual timetable list and the credits generated from it.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { clientCredits, FILES, publishers } from "../transit-credits.ts";

import {
  type Feed,
  files,
  gtfs,
  host,
  list,
  python,
  root,
  run,
  SCRIPTS,
  state,
  zipPath,
} from "./transit-fixture.ts";

describe("transit-feeds.jsonl", () => {
  const feeds = readFileSync(join(SCRIPTS, "transit-feeds.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Feed);

  it("names them too of every feed whose file our server passes on", () => {
    const passed = feeds.filter((f) => f.fetch);
    expect(passed.map((f) => f.id)).toEqual([
      "hr-zagreb",
      "pl-warszawa",
      "ro-ferotrafic",
      "ro-rail",
    ]);
    for (const f of passed) {
      // (it goes into a header: apps/transit/src/timetables.ts)
      expect(f.url, f.id).toMatch(/^[!-~]+$/);
      expect(f.licence_at, f.id).toMatch(/^https?:\/\//);
      expect(f.credit, f.id).toBeTruthy();
      // prepared before it is passed on (PASSED_ON), so its own options would come too late
      if (f.licence !== "ZTM-Warszawa-open-data") continue;
      const own = /^(rail_|bus_class|headsigns|trip_transfers|filler_transfer)/;
      expect(
        Object.keys(f).filter((k) => own.test(k)),
        f.id,
      ).toEqual([]);
    }
  });

  it("names the licence, its page and the credit of every feed that is on", () => {
    const licences = JSON.parse(
      python(
        "import json, runpy, sys; print(json.dumps(list(runpy.run_path(sys.argv[1])['LICENCES'])))",
        join(SCRIPTS, "transit-feeds.py"),
      ),
    ) as string[];
    const on = feeds.filter((f) => !f.off);
    expect(on.length).toBeGreaterThan(300);
    for (const f of on) {
      expect(licences, f.id).toContain(f.licence);
      expect(f.licence_at, f.id).toMatch(/^https?:\/\//);
      expect(f.credit, f.id).toBeTruthy();
      // a name for all its plain rail: only where that is all of one kind
      if (f.rail_name) expect(f.rail_class, f.id).toMatch(/^1\d\d$/);
      for (const url of f.rt ?? []) expect(url, f.id).toMatch(/^https?:\/\//);
      if (Array.isArray(f.rt_adapter)) expect(f.rt_adapter, f.id).toHaveLength(f.rt?.length ?? 0);
      if (f.rt_licence) expect(licences, f.id).toContain(f.rt_licence);
      // share-alike: ODbL only with the French access point's conditions
      // (docs/data-sources/transit-timetable.md)
      if (f.licence?.startsWith("ODbL"))
        expect(f.licence_at, f.id).toMatch(/^https:\/\/transport\.data\.gouv\.fr\/datasets\//);
    }
    // no key or token in an address
    for (const f of feeds) {
      expect([f.url, ...(f.rt ?? [])].join(" "), f.id).not.toMatch(/(api_?key|token|apikey)=/i);
    }
  });

  it("takes only the bus companies from the file that has a copy of CP's trains", () => {
    // (CP gives no licence for its timetable)
    const only = feeds.find((f) => f.id === "pt-tamega-e-sousa")?.only_agencies ?? [];
    expect(only).toHaveLength(4);
    for (const name of only) expect(name).toMatch(/Transporte/);
    expect(only.join()).not.toMatch(/\bCP\b|comboios/i);
  });

  it("compares individual Montélibus trips with Drôme instead of dropping seven lines", async () => {
    list(...feeds.filter((f) => ["fr-montelibus", "fr-drome-26"].includes(f.id)));
    const { out } = await run(["shell"], { TRANSIT_COUNTRIES: "fr" });
    expect(out).toContain(`prepare fr-montelibus|--not-in|${zipPath("fr-drome-26")}`);
    expect(out).toContain("prepare fr-montelibus|--not-in-m|100");
    expect(out.match(/^prepare fr-montelibus\|--not-in-bus-line\|/gm)).toHaveLength(7);
    expect(out).not.toContain("prepare fr-montelibus|--drop-line|");
  });

  it("gives the region the feeds of the countries with a timetable, and the coaches", () => {
    // (a copy: in the checkout the options also depend on the timetables downloaded there)
    for (const f of [
      "transit-feeds.sh",
      "transit-feeds.jsonl",
      "sharing-feeds.py",
      "sharing-feeds.jsonl",
      "regions.sh",
    ]) {
      copyFileSync(join(SCRIPTS, f), join(root, "scripts/data", f));
    }
    const sh = execFileSync(
      "bash",
      [
        "-c",
        `source "$1/transit-feeds.sh"; printf '%s\\n' "\${TRANSIT_FEEDS[@]%%|*}" "\${TRANSIT_RT_FEEDS[@]%%|*}" "merged $(printf '%s\n' "\${TRANSIT_PREPARE[@]}" | grep -c same-trips)" "prepare \${#TRANSIT_PREPARE[@]}"`,
        "_",
        join(root, "scripts/data"),
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH } },
    );
    // (France's 411 files and their realtime apart)
    const ids = sh.trim().split("\n");
    expect(ids.filter((id) => !id.startsWith("fr-"))).toEqual([
      ..."de nl lu ch al-tirana at-oebb at-wiener-linien".split(" "),
      ..."be-delijn be-sncb be-stib be-tec bg-aytos bg-sofia".split(" "),
      ..."cy-famagusta cy-intercity cy-larnaca".split(" "),
      ..."cy-limassol cy-nicosia cy-pafos cy-pame-express cz-brno cz-pid cz-pmdp dk ee".split(" "),
      "es-amb",
      "es-catalonia-intercity-bus",
      ..."es-euskadi-alavabus es-euskadi-arrasate es-euskadi-bilbobus".split(" "),
      ..."es-euskadi-bizkaibus es-euskadi-dbus es-euskadi-ekialdebus".split(" "),
      ..."es-euskadi-errenteria es-euskadi-euskotren es-euskadi-euskotren-bus".split(" "),
      ..."es-euskadi-funicular es-euskadi-goierrialdea es-euskadi-guipuzkoana".split(" "),
      ..."es-euskadi-hernaniko es-euskadi-irunbus es-euskadi-la-union".split(" "),
      ..."es-euskadi-lasarte-muittu es-euskadi-onati es-euskadi-pesa-lurraldebus".split(" "),
      ..."es-euskadi-tbh-lurraldebus es-euskadi-tolosaldea es-euskadi-tuvisa".split(" "),
      ..."es-euskadi-udalbus-eibar es-euskadi-urbano-de-tolosa".split(" "),
      ..."es-euskadi-xorrola-oiartzun es-euskadi-zarauzko-hiribusa es-fgc es-generalitat-valenciana es-madrid-bus".split(
        " ",
      ),
      ..."es-madrid-interurban es-madrid-rail es-malaga es-mallorca es-metro-bilbao".split(" "),
      ..."es-renfe es-renfe-cercanias es-valencia eu-blablacar-bus eu-flixbus fi".split(" "),
      ..."gb-east-anglia gb-east-midlands gb-london gb-north-east gb-north-west gb-scotland".split(
        " ",
      ),
      ..."gb-south-east gb-south-west gb-wales gb-west-midlands gb-yorkshire".split(" "),
      ..."hr-gradski-parking hr-hz hr-zagreb hu-bkk hu-mor ie ie-ferries is it-bologna it-calabria".split(
        " ",
      ),
      ..."it-campania-eav it-ferrara it-genova it-lecce it-lombardia-trenord it-milano it-roma".split(
        " ",
      ),
      ..."it-sardegna-arst it-sardegna-aspo-olbia".split(" "),
      ..."it-sardegna-contributate it-sardegna-ctm".split(" "),
      ..."it-sardegna-ferries it-sardegna-trenitalia it-sta it-toscana-autolinee it-toscana-tft".split(
        " ",
      ),
      ..."it-trento it-trento-extraurbano it-venezia-actv-aut it-venezia-actv-nav".split(" "),
      ..."lt lv-riga lv-vivi mc-horaires-reseau-urbain no pl-gdansk pl-gdynia".split(" "),
      ..."pl-koleje-malopolskie-ald pl-koleje-malopolskie-rail pl-krakow-a pl-krakow-m pl-krakow-t pl-legnica pl-lodz pl-mpk-wroclaw pl-pabianice pl-polregio pl-poznan pl-slupsk pl-szczecin pl-torun pl-transportgzm pl-zielona-gora".split(
        " ",
      ),
      ..."pt-carris pt-carris-metropolitana pt-cascais pt-coimbra pt-fertagus".split(" "),
      ..."pt-madeira-siga pt-metro-lisboa pt-metro-transportes-do-sul".split(" "),
      ..."pt-tamega-e-sousa ro-ferotrafic ro-rail rs-beograd rs-beograd-suburban rs-kragujevac rs-nis se".split(
        " ",
      ),
      ..."si-nap sk-bratislava sk-dpmp sk-zsr".split(" "),
      // realtime
      ..."de de nl nl nl lu at-wiener-linien bg-sofia bg-sofia bg-sofia".split(" "),
      ..."cy-famagusta cy-intercity cy-larnaca cy-limassol cy-nicosia cy-pafos".split(" "),
      ..."cz-pid cz-pid es-euskadi-euskotren es-euskadi-tuvisa".split(" "),
      ..."es-fgc es-metro-bilbao es-metro-bilbao es-renfe".split(" "),
      ..."es-renfe-cercanias es-renfe-cercanias fi fi hu-mor".split(" "),
      ..."it-roma it-toscana-autolinee it-toscana-autolinee no no".split(" "),
      ..."pl-gdansk pl-gdynia pl-krakow-a pl-krakow-a pl-krakow-m pl-krakow-m".split(" "),
      ..."pl-krakow-t pl-krakow-t pl-lodz pl-lodz pl-poznan pl-szczecin pl-szczecin pl-szczecin".split(
        " ",
      ),
      "pt-carris-metropolitana",
      "merged 395",
      "prepare 499",
    ]);
    expect(ids.filter((id) => id.startsWith("fr-")).length).toBeGreaterThan(300);
    for (const id of ["de", "nl", "lu", "ch"]) {
      expect(feeds.find((f) => f.id === id)?.required, id).toBe(true);
    }
  });
});

describe("transit-credits.ts", () => {
  it("keeps the publishers in the apps in step with the list", () => {
    const { ts, page, kt } = clientCredits(publishers());
    expect(readFileSync(FILES.ts, "utf8")).toBe(ts);
    expect(readFileSync(FILES.page, "utf8")).toBe(page);
    expect(readFileSync(FILES.kt, "utf8")).toBe(kt);
  });

  it("leaves them to the page once they don't fit into a line", () => {
    const many = publishers("de fr gb");
    expect(many.timetables.length).toBeGreaterThan(100);
    const { ts, page, kt } = clientCredits(many);
    expect(page.match(/ name: /g)?.length).toBeGreaterThan(100);
    expect(ts).toContain(
      "TIMETABLE_PUBLISHERS: Array<{ name: string; licence: string; url: string }> = [];",
    );
    expect(kt).toContain("listOf()");
  });
});

it("takes the latest start already in effect from Wrocław’s out-of-order list", async () => {
  const row = (date: string, id: number) =>
    `<tr><td>OtwartyWroclaw_rozklad_jazdy_GTFS_${date}</td>
       <td>2026-12-28 10:32</td><td>zip</td><td>9 MB</td>
       <td><a href="/hdb/download/${id}/">ZIP</a></td></tr>`;
  files["/hdb/ft/6/"] = {
    body: Buffer.from(row("30112026", 10) + row("22122026", 9) + row("25122026", 11)),
  };
  files["/hdb/download/9/"] = { body: gtfs(3, "20261222", "20261224") };
  const catalogue = readFileSync(join(SCRIPTS, "transit-feeds.jsonl"), "utf8");
  const feed = catalogue
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Feed)
    .find((f) => f.id === "pl-mpk-wroclaw");
  list({ id: "a", url: feed?.url.replaceAll("https://open-data.cui.wroclaw.pl", host) });
  expect((await run(["download"])).out).toContain("1 up to date, 0 failed");
  expect(state().a.source).toBe(`${host}/hdb/download/9/`);
  expect((await run(["report"], { OWM_TODAY: "2026-12-24" })).code).toBe(0);
  expect((await run(["report"], { OWM_TODAY: "2026-12-25" })).code).toBe(1);
});
