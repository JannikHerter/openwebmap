import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXml } from "@openwebmap/shared/xml";
import { describe, expect, it, vi } from "vitest";
import { WarningStore } from "../src/weather/dwd.ts";
import {
  MeteoAlarm,
  membersOf,
  parseCap,
  parseFeed,
  parsePolygon,
} from "../src/weather/meteoalarm.ts";
import { ALIASES_URL, OUTLINES_URL, streamFeatures } from "../src/weather/meteoalarm-areas.ts";
import { inShape, shapeOf, simplifyRing } from "../src/weather/shapes.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const CAP = fixture("meteoalarm-cap.xml");
const FEED = fixture("meteoalarm-feed.xml");
const VADUZ: [number, number] = [9.5215, 47.141];
const DURING = Date.parse("2026-12-21T23:00:00Z");

const square = (w: number, s: number, e: number, n: number) =>
  shapeOf([[Float32Array.from([w, s, e, s, e, n, w, n, w, s])]]);

/** A feed that names these files, each with a polygon. */
const feedOf = (...ids: string[]) =>
  `<feed>${ids
    .map(
      (id) =>
        `<entry><polygon/><expires>2026-12-22T07:00:00Z</expires><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland/${id}"/></entry>`,
    )
    .join("")}</feed>`;

/** MeteoAlarm's server: what each address answers, and what was asked. */
function server(answers: Record<string, string | number>) {
  const asked: string[] = [];
  const impl = (async (url: string) => {
    const name = url.slice(url.lastIndexOf("/") + 1);
    asked.push(name);
    const answer = answers[name] ?? 404;
    return typeof answer === "number"
      ? new Response("", { status: answer })
      : new Response(answer, { status: 200 });
  }) as unknown as typeof fetch;
  return { answers, asked, impl };
}
const SWISS = "meteoalarm-legacy-atom-switzerland";

describe("XML", () => {
  it("reads prefixes, attributes, entities, CDATA and comments", () => {
    const [a] = parseXml(
      `<?xml version="1.0"?><!-- <x> --><c:a k='1 &amp; 2' x:y="z"><b/>1 &lt; 2 &#38; &#x41;<![CDATA[<i>]]></c:a>`,
    ).children;
    expect(a).toMatchObject({ name: "a", attrs: { k: "1 & 2" }, text: "1 < 2 & A<i>" });
    expect(a?.children[0]?.name).toBe("b");
  });

  it("refuses a file that was cut off or doesn't match", () => {
    for (const bad of ["<a><b></a>", "<a>", "</a>", "<a", "<!DOCTYPE a><a/>"])
      expect(() => parseXml(bad), bad).toThrow();
  });
});

describe("MeteoAlarm feeds", () => {
  it("names each file once, with its last end and all its codes, only from MeteoAlarm", () => {
    expect(parseFeed(FEED)).toEqual([
      {
        url: "https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland/ice",
        expires: Date.parse("2026-12-22T07:00:00Z"),
        urgent: false,
        polygon: true,
        codes: [],
        coast: false,
      },
      {
        url: "https://feeds.meteoalarm.org/api/v1/warnings/feeds-switzerland/coded",
        expires: Date.parse("2026-12-22T09:00:00Z"),
        urgent: true,
        polygon: false,
        codes: ["EMMA_ID:XX001", "EMMA_ID:XX002"],
        coast: false,
      },
    ]);
  });

  it("asks only for the region's countries without a feed of their own, Liechtenstein's once", () => {
    const slugs = (...codes: string[]) => membersOf(codes).map((m) => m.slug);
    expect(slugs("de", "nl", "be", "lu", "at", "ch", "li")).toEqual(["belgium", "switzerland"]);
    expect(slugs("xk", "es", "fi")).toEqual([]);
  });
});

describe("CAP files", () => {
  it("reads one warning with its texts by language, service and time of issue", () => {
    const alert = parseCap(CAP, "ice", "MeteoSwiss");
    expect(alert.warnings.map((w) => w.warning)).toEqual([
      {
        id: "meteoalarm:ice:0",
        group: "SNOW_ICE",
        severity: "moderate",
        headline: "Strassenglättegefahr",
        description: "- Art der Gefahr: Eisglättegefahr durch überfrierende Nässe",
        instruction: expect.stringMatching(/^Informationen zur Verkehrslage/),
        source: "meteoalarm",
        issuer: "MeteoSwiss",
        issued: "2026-12-21T19:52:13.000Z",
        lang: "de",
        // (Romansh isn't a language of the apps)
        translations: {
          en: {
            headline: "Danger of road icing",
            description: "- Type of the danger: danger of slippery icy roads",
            instruction: expect.stringMatching(/^Stay informed/),
          },
        },
        onset: "2026-12-21T20:30:00.000Z",
        expires: "2026-12-22T05:00:00.000Z",
      },
    ]);
    const shape = alert.warnings[0]?.shapes[0];
    // CAP writes latitude first
    expect(shape && inShape(VADUZ, shape)).toBe(true);
    expect(shape && inShape([8.54, 47.37], shape)).toBe(false);
  });

  it("keeps yellow, orange and red; green, tests and cancellations show nothing", () => {
    const severity = (from: string, to: string) =>
      parseCap(CAP.replaceAll(from, to), "x", undefined).warnings.map((w) => w.warning.severity);
    expect(severity("2; yellow; Moderate", "3; Orange; Severe")).toEqual(["severe"]);
    expect(severity("2; yellow; Moderate", "4; red; Extreme")).toEqual(["extreme"]);
    expect(severity("2; yellow; Moderate", "1; green; Minor")).toEqual([]);
    expect(severity("<status>Actual", "<status>Test")).toEqual([]);
    expect(severity("<msgType>Alert", "<msgType>Cancel")).toEqual([]);
    expect(severity("<scope>Public", "<scope>Restricted")).toEqual([]);
  });

  it("makes two warnings of blocks with different times", () => {
    const at = CAP.indexOf("<language>de");
    const later = CAP.slice(0, at) + CAP.slice(at).replace("22T05:00", "22T09:00");
    expect(parseCap(later, "x", undefined).warnings.map((w) => w.warning.expires)).toEqual([
      "2026-12-22T05:00:00.000Z",
      "2026-12-22T09:00:00.000Z",
    ]);
  });

  it("places a code only with its outline, and prefers what the file asks for", () => {
    const coded = CAP.replace(
      /<polygon>[^<]*<\/polygon>/g,
      "<geocode><valueName>NUTS3</valueName><value>XX1</value></geocode>",
    );
    expect(parseCap(coded, "x", undefined)).toMatchObject({
      warnings: [],
      unplaced: [Date.parse("2026-12-22T05:00:00Z")],
    });
    const outline = square(9, 47, 10, 48);
    const codes = new Map([["NUTS3:XX1", outline]]);
    expect(parseCap(coded, "x", undefined, { eumetnet: codes }).warnings[0]?.shapes).toEqual([
      outline,
    ]);
    const both = (use: string) =>
      CAP.replaceAll(
        "<polygon>",
        "<geocode><valueName>NUTS3</valueName><value>XX1</value></geocode><polygon>",
      ).replaceAll(
        "<parameter><valueName>awareness_type",
        `<parameter><valueName>use_polygon_over_geocode</valueName><value>${use}</value></parameter>$&`,
      );
    expect(
      parseCap(both("False"), "x", undefined, { eumetnet: codes }).warnings[0]?.shapes,
    ).toEqual([outline]);
    expect(
      parseCap(both("True"), "x", undefined, { eumetnet: codes }).warnings[0]?.shapes,
    ).not.toEqual([outline]);
  });

  it("makes a warning each of blocks that say the same, paired by language", () => {
    const [block = ""] = /<info>[\s\S]*<\/info>/.exec(CAP) ?? [];
    // (a feed gone wrong can repeat one thousands of times)
    const get = vi.spyOn(Map.prototype, "get");
    const { warnings } = parseCap(CAP.replace(block, block.repeat(50)), "x", undefined);
    const lookups = get.mock.calls.length;
    get.mockRestore();
    expect(warnings).toHaveLength(50);
    for (const { warning } of warnings)
      expect([warning.lang, Object.keys(warning.translations ?? {})]).toEqual(["de", ["en"]]);
    // a few for each block, not one for each block before it
    expect(lookups).toBeLessThan(50 * 3 * 10);
  });

  it("refuses broken polygons", () => {
    expect(parsePolygon("1,2 3,4 5,6 1,2")).toEqual(Float32Array.from([2, 1, 4, 3, 6, 5, 2, 1]));
    for (const bad of ["", "1,2 3,4 1,2", "1,2 3,4 5 1,2", "1,2 95,4 5,6 1,2", "1,2 x,4 5,6 1,2"])
      expect(parsePolygon(bad), bad).toBeUndefined();
  });
});

describe("polling MeteoAlarm", () => {
  const at = (store: MeteoAlarm, now = DURING) => [...store.warnings(now)].map((w) => w.warning.id);

  it("reads each file once, skips codes without an outline, drops what ended or left the feed", async () => {
    const { answers, asked, impl } = server({ [SWISS]: FEED, ice: CAP });
    const store = new MeteoAlarm(["ch", "li"], "test", impl);
    await store.poll(DURING);
    expect(asked).toEqual([SWISS, "ice"]);
    expect(at(store)).toEqual(["meteoalarm:ice:0"]);
    expect(at(store, Date.parse("2026-12-22T05:00:01Z"))).toEqual([]);
    expect(store.summary(DURING)).toBe(
      "1 warnings from 1 feeds, without an outline: switzerland 1",
    );
    // not again before four minutes have passed
    await store.poll(DURING + 200_000);
    await store.poll(DURING + 240_000);
    expect(asked).toEqual([SWISS, "ice", SWISS]);
    answers[SWISS] = feedOf();
    await store.poll(DURING + 480_000);
    expect(at(store)).toEqual([]);
  });

  it("asks for a country the region gains while it runs, and keeps the others' warnings", async () => {
    const { answers, asked, impl } = server({ [SWISS]: feedOf("ice"), ice: CAP });
    const store = new MeteoAlarm(["de"], "test", impl);
    await store.poll(DURING);
    expect(asked).toEqual([]);
    store.serve(["de", "ch"]);
    await store.poll(DURING);
    expect(asked).toEqual([SWISS, "ice"]);
    answers[SWISS] = 503;
    store.serve(["de", "ch", "no"]);
    await store.poll(DURING + 20_000);
    expect(asked.slice(2)).toEqual([expect.stringContaining("norway")]);
    expect(at(store)).toEqual(["meteoalarm:ice:0"]);
  });

  it("asks again a minute after a failure and keeps the last warnings meanwhile", async () => {
    const { answers, asked, impl } = server({ [SWISS]: feedOf("ice"), ice: CAP });
    const store = new MeteoAlarm(["ch"], "test", impl);
    await store.poll(DURING);
    answers[SWISS] = 503;
    const log: string[] = [];
    await store.poll(DURING + 240_000, (line) => log.push(line));
    expect(log).toEqual(["MeteoAlarm switzerland failed: Error: HTTP 503"]);
    expect(at(store)).toEqual(["meteoalarm:ice:0"]);
    answers[SWISS] = feedOf();
    await store.poll(DURING + 290_000);
    expect(asked).toHaveLength(3);
    await store.poll(DURING + 300_000);
    expect(at(store)).toEqual([]);
  });

  it("shows the files it could read and asks for the others again", async () => {
    const { answers, asked, impl } = server({ [SWISS]: feedOf("ice", "late"), ice: CAP });
    const store = new MeteoAlarm(["ch"], "test", impl);
    await store.poll(DURING);
    expect(at(store)).toEqual(["meteoalarm:ice:0"]);
    answers.late = CAP.replace("9a71e3", "other");
    await store.poll(DURING + 60_000);
    expect(at(store)).toEqual(["meteoalarm:ice:0", "meteoalarm:late:0"]);
    expect(asked).toEqual([SWISS, "ice", "late", SWISS, "late"]);
  });

  it("drops a warning that another one replaces, also when it only ends it", async () => {
    const update = (level: string) =>
      CAP.replace("9a71e3</identifier>", "update</identifier>")
        .replace("<msgType>Alert", "<msgType>Update")
        .replaceAll("2; yellow; Moderate", level)
        .replace(
          "<info>",
          "<references>meteoalarm.cap@meteoswiss.ch, 2.49.0.0.756.0.CH.2612212052179ba7123d6d6ade9a71e3, 2026-12-21T20:52:13+01:00</references><info>",
        );
    for (const [level, left] of [
      ["3; orange; Severe", ["meteoalarm:update:0"]],
      ["1; green; Minor", []],
    ] as const) {
      const { asked, impl } = server({
        [SWISS]: feedOf("ice", "update"),
        ice: CAP,
        update: update(level),
      });
      const store = new MeteoAlarm(["ch"], "test", impl);
      await store.poll(DURING);
      await store.poll(DURING + 240_000);
      expect(at(store)).toEqual(left);
      // the replaced one's file isn't read again
      expect(asked.filter((name) => name === "ice")).toHaveLength(1);
    }
  });

  it("doesn't let a country with many files or a slow answer hold up the others", async () => {
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let atOnce = 0;
    let most = 0;
    const impl = (async (url: string) => {
      const name = url.slice(url.lastIndexOf("/") + 1);
      if (name === "meteoalarm-legacy-atom-norway")
        return new Response(feedOf(...Array.from({ length: 20 }, (_, i) => `file${i}`)));
      if (name === SWISS) return new Response(feedOf("ice"));
      if (name === "ice") return new Response(CAP);
      most = Math.max(most, ++atOnce);
      await slow;
      atOnce--;
      return new Response(CAP);
    }) as unknown as typeof fetch;
    const store = new MeteoAlarm(["no", "ch"], "test", impl);
    const all = store.poll(DURING);
    await expect.poll(() => at(store)).toEqual(["meteoalarm:ice:0"]);
    release();
    await all;
    expect(most).toBe(4);
    expect(at(store)).toHaveLength(21);
  });

  it("with the outlines, places coded warnings too (off by default)", async () => {
    const outlines = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { code: "CH001", country: "CH", type: "EMMA_ID", name: 'x}]\\"' },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [9, 47],
                [10, 47],
                [10, 48],
                [9, 48],
                [9, 47],
              ],
            ],
          },
        },
        {
          type: "Feature",
          properties: { code: "PL1", country: "PL", type: "EMMA_ID" },
          geometry: null,
        },
      ],
    };
    const { impl } = server({
      [SWISS]: FEED.replace("XX001", "XX9").replace("EMMA_ID", "NUTS3"),
      ice: 404,
      coded: CAP.replace(
        /<polygon>[^<]*<\/polygon>/g,
        "<geocode><valueName>NUTS3</valueName><value>XX9</value></geocode>",
      ),
      [OUTLINES_URL.slice(OUTLINES_URL.lastIndexOf("/") + 1)]: JSON.stringify(outlines),
      [ALIASES_URL.slice(ALIASES_URL.lastIndexOf("/") + 1)]:
        "CODE,ALIAS_CODE,ALIAS_TYPE\nCH001,XX9,NUTS3\nPL1,YY9,NUTS3\n",
    });
    const store = new MeteoAlarm(["ch"], "test", impl);
    expect(await store.loadAreas()).toBe(2);
    await store.poll(DURING);
    expect(at(store)).toEqual(["meteoalarm:coded:0"]);
    // EUMETNET's outline is not passed on: the map doesn't draw it and says that one is missing
    const all = new WarningStore("test", impl, [], { store, own: [], asked: [] });
    expect(all.onMap(["ch"], ["meteoalarm"], { now: DURING }).warnings).toEqual([]);
    expect(all.areasOf(["meteoalarm:coded:0"], DURING).areas).toEqual([]);
    expect(store.mapFeeds(DURING)).toMatchObject([{ country: "ch", missing: true }]);
  });
});

describe("outlines", () => {
  it("reads features however the file is cut into pieces, and notices a cut-off file", async () => {
    const text = `{"crs":{"features":1},"features" : [{"a":"}\\\\\\"{"},{"b":{"c":[1]}}],"type":"x"}`;
    for (let size = 1; size <= text.length; size++) {
      const read = async (end: number) => {
        async function* chunks() {
          for (let i = 0; i < end; i += size) yield text.slice(i, Math.min(end, i + size));
        }
        const out: unknown[] = [];
        for await (const f of streamFeatures(chunks())) out.push(f);
        return out;
      };
      expect(await read(text.length), String(size)).toEqual([{ a: '}\\"{' }, { b: { c: [1] } }]);
      await expect(read(text.length - 15)).rejects.toThrow(/ended early/);
    }
  });

  it("simplifies a ring within the tolerance, and tests holes", () => {
    const ring = [
      [0, 0],
      [1, 0.001],
      [2, 0],
      [2, 2],
      [0, 0],
    ];
    expect(simplifyRing(ring, 0.01)).toEqual(Float32Array.from([0, 0, 2, 0, 2, 2, 0, 0]));
    const hole = shapeOf([
      [
        Float32Array.from([0, 0, 4, 0, 4, 4, 0, 4, 0, 0]),
        Float32Array.from([1, 1, 2, 1, 2, 2, 1, 2, 1, 1]),
      ],
    ]);
    expect(hole).toMatchObject({ bbox: [0, 0, 4, 4], points: 10 });
    expect([inShape([3, 3], hole), inShape([1.5, 1.5], hole)]).toEqual([true, false]);
  });
});

describe("warnings next to the countries with their own feed", () => {
  it("never adds MeteoAlarm's inside them, but does right at the border", async () => {
    const { impl } = server({ [SWISS]: feedOf("ice"), ice: CAP });
    const neighbours = new MeteoAlarm(["ch", "li"], "test", impl);
    await neighbours.poll(DURING);
    // the warned area is 9.47–9.64° E, 47.05–47.27° N
    const store = new WarningStore("test", fetch, [], {
      store: neighbours,
      own: [square(9.53, 47, 10, 48)],
      asked: [square(9, 47, 9.54, 48)],
    });
    const ids = (...points: Array<[number, number]>) =>
      store.at(points, DURING).warnings.map((w) => w.id);
    expect(ids(VADUZ)).toEqual(["meteoalarm:ice:0"]);
    expect(ids([9.56, 47.1])).toEqual([]);
    expect(ids([9.535, 47.1])).toEqual(["meteoalarm:ice:0"]);
    expect(ids([9.56, 47.1], VADUZ, [8, 47])).toEqual(["meteoalarm:ice:0"]);
  });
});

it("reads Iceland's linked polygon even without one in Atom and honours only public, actual cancellations", async () => {
  const atom = (id: string) =>
    `<entry>${id === "end" ? "<message_type>Cancel</message_type><expires>2026-12-21T22:00:00Z</expires>" : ""}<geocode><valueName>EMMA_ID</valueName><value>IS007</value></geocode><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-iceland/${id}"/></entry>`;
  const feed = "meteoalarm-legacy-atom-iceland";
  const cancel = (status: string) =>
    `<alert><identifier>stop</identifier><sent>2026-12-21T22:00:00Z</sent><scope>Public</scope><status>${status}</status><msgType>Cancel</msgType><references>sender,original,2026-12-21T19:52:13Z</references></alert>`;
  const { answers, impl } = server({
    [feed]: `<feed>${atom("wind")}${atom("test")}</feed>`,
    wind: CAP.replace(/<identifier>.*?<\/identifier>/, "<identifier>original</identifier>"),
    test: cancel("Test"),
    end: cancel("Actual"),
  });
  const store = new MeteoAlarm(["is"], "test", impl);
  await store.poll(DURING);
  expect([...store.warnings(DURING)]).toHaveLength(1);
  answers[feed] = `<feed>${atom("wind")}${atom("end")}</feed>`;
  await store.poll(DURING + 240_000);
  expect([...store.warnings(DURING + 240_000)]).toHaveLength(0);
  const restarted = new MeteoAlarm(["is"], "test", impl);
  await restarted.poll(DURING);
  expect([...restarted.warnings(DURING)]).toHaveLength(0);
});
