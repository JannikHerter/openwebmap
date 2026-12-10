import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linkDetectors } from "../src/sources/detectors.ts";
import {
  createMivSource,
  type MivLane,
  type MivValue,
  mivCrossSections,
  mivDetectors,
  parseMivLane,
  parseMivValue,
} from "../src/sources/miv.ts";
import { streamRecords, type XmlNode } from "../src/xml.ts";
import { pollContext, stubFetch } from "./poll-context.ts";

async function records(xml: string): Promise<XmlNode[]> {
  const nodes: XmlNode[] = [];
  async function* text() {
    yield xml;
  }
  await streamRecords(text(), "meetpunt", (n) => nodes.push(n));
  return nodes;
}
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

async function lanes(): Promise<MivLane[]> {
  return (await records(fixture("miv-config.xml"))).flatMap((n) => parseMivLane(n) ?? []);
}
async function values(): Promise<Map<string, MivValue>> {
  const out = new Map<string, MivValue>();
  for (const n of await records(fixture("miv-verkeersdata.xml"))) {
    const v = parseMivValue(n);
    if (v) out.set(v.id, v.value);
  }
  return out;
}

describe("Meten-in-Vlaanderen", () => {
  it("keeps the lanes of main carriageways, not ramps or rush-hour lanes", async () => {
    const all = await records(fixture("miv-config.xml"));
    expect(all).toHaveLength(17);
    const kept = await lanes();
    expect(kept).toHaveLength(15);
    expect(kept[0]).toEqual({
      id: "4984",
      carriageway: "A0010001",
      kmp: "14,283",
      lane: 10,
      position: [expect.closeTo(4.4534, 3), expect.closeTo(51.0117, 3)],
    });
    expect(kept.some((l) => l.carriageway === "A0121311")).toBe(false);
  });

  it("finds each cross-section's driving direction from its lanes", async () => {
    const sections = mivCrossSections(await lanes());
    expect(sections).toHaveLength(5);
    // E19 near Mechelen: A0010001 drives north to Antwerp, A0010002 south to Brussels
    for (const s of sections) {
      const north = s.heading[1];
      if (s.carriageway === "A0010001") expect(north).toBeGreaterThan(0.9);
      else expect(north).toBeLessThan(-0.9);
    }
    const first = sections.find((s) => s.id === "A0010001-14.283");
    expect(first?.lanes).toEqual(["4984", "4985", "4986"]);
  });

  it("links consecutive cross-sections downstream", async () => {
    const detectors = mivDetectors(mivCrossSections(await lanes()), new Map());
    const links = linkDetectors(detectors).map((l) => `${l.from.id}>${l.to.id}`);
    expect(links.sort()).toEqual([
      "A0010001-14.283>A0010001-15.026",
      "A0010001-15.026>A0010001-15.951",
      "A0010002-15.025>A0010002-14.289",
    ]);
  });

  it("reads valid values only and averages harmonically over all vehicles", async () => {
    const v = await values();
    // 4989: no vehicles in any class (speed 252) → no value
    expect(v.has("4989")).toBe(false);
    expect(v.get("4984")).toMatchObject({ count: 16, measuredAt: "2026-12-06T09:54:00+01:00" });
    const detectors = mivDetectors(mivCrossSections(await lanes()), v);
    const d = detectors.find((x) => x.id === "A0010001-14.283");
    const inverse = 15 / 104 + 1 / 92 + 18 / 116 + 6 / 127;
    expect(d?.speedKph).toBeCloseTo(40 / inverse, 6);
    expect(d?.measuredAt).toBe("2026-12-06T08:54:00.000Z");
  });

  it("needs a few vehicles in the minute", async () => {
    const sections = mivCrossSections(await lanes());
    const two = new Map([
      ["4984", { count: 2, inverseSpeedSum: 2 / 85, measuredAt: "2026-12-06T09:54:00+01:00" }],
    ]);
    expect(
      mivDetectors(sections, two).find((d) => d.id === "A0010001-14.283")?.speedKph,
    ).toBeUndefined();
  });

  it("leaves out a lane stuck on an old minute", async () => {
    const sections = mivCrossSections(await lanes());
    const section = sections.find((d) => d.id === "A0010001-14.283");
    const [fresh, stuck] = section?.lanes ?? [];
    if (!fresh || !stuck) throw new Error("fixture: needs two lanes");
    const values = new Map([
      [fresh, { count: 10, inverseSpeedSum: 10 / 100, measuredAt: "2026-12-06T09:54:00+01:00" }],
      [stuck, { count: 10, inverseSpeedSum: 10 / 20, measuredAt: "2026-12-06T09:30:00+01:00" }],
    ]);
    const d = mivDetectors(sections, values).find((x) => x.id === section?.id);
    expect(d?.speedKph).toBeCloseTo(100);
    expect(d?.measuredAt).toBe("2026-12-06T08:54:00.000Z");
  });

  it("skips defect, invalid and unavailable detectors and the special speeds", async () => {
    const lane = (flags: string, data: string) =>
      `<meetpunt unieke_id="1"><tijd_waarneming>2026-12-06T09:54:00+01:00</tijd_waarneming>${flags}${data}</meetpunt>`;
    const ok =
      "<actueel_publicatie>1</actueel_publicatie><beschikbaar>1</beschikbaar><defect>0</defect><geldig>0</geldig>";
    const data = (n: number, v: number) =>
      `<meetdata klasse_id="2"><verkeersintensiteit>${n}</verkeersintensiteit><voertuigsnelheid_harmonisch>${v}</voertuigsnelheid_harmonisch></meetdata>`;
    const parse = async (xml: string) => parseMivValue((await records(xml))[0] as XmlNode);
    expect(await parse(lane(ok, data(5, 100)))).toMatchObject({ id: "1", value: { count: 5 } });
    expect(await parse(lane(ok.replace("<defect>0", "<defect>1"), data(5, 100)))).toBeUndefined();
    expect(await parse(lane(ok.replace("<geldig>0", "<geldig>2"), data(5, 100)))).toBeUndefined();
    expect(
      await parse(lane(ok.replace("<beschikbaar>1", "<beschikbaar>0"), data(5, 100))),
    ).toBeUndefined();
    expect(
      await parse(lane(ok.replace("<actueel_publicatie>1", "<actueel_publicatie>0"), data(5, 100))),
    ).toBeUndefined();
    expect(await parse(lane(ok, data(5, 254)))).toBeUndefined();
    expect(await parse(lane(ok, data(5, 251)))).toBeUndefined();
  });
});

describe("Meten-in-Vlaanderen: polling", () => {
  afterEach(() => vi.unstubAllGlobals());

  const isConfig = (url: string) => url.endsWith("/configuratie/xml");
  /** The feed: the configuration (while `configUp.value`) and the values, timed at the poll. */
  function feed(now: () => number, configUp = { value: true }) {
    const urls = stubFetch((url) => {
      if (isConfig(url))
        return configUp.value
          ? new Response(fixture("miv-config.xml"))
          : new Response("busy", { status: 503 });
      // values older than 15 minutes would be ignored
      const at = new Date(now()).toISOString();
      return new Response(
        fixture("miv-verkeersdata.xml").replace(
          /<tijd_waarneming>[^<]*/g,
          `<tijd_waarneming>${at}`,
        ),
      );
    });
    return { configRequests: () => urls.filter(isConfig).length, configUp };
  }

  it("keeps the old configuration when a refresh fails and tries again in an hour", async () => {
    const clock = pollContext("2026-12-06T09:00:00Z");
    const { configRequests, configUp } = feed(clock.now);
    const source = createMivSource();
    const first = await source.poll(clock.ctx);
    expect(first.itemCount).toBeGreaterThan(0);
    expect(configRequests()).toBe(1);

    // two minutes later: the configuration is still fresh, only the values are downloaded
    clock.advance(120_000);
    await source.poll(clock.ctx);
    expect(configRequests()).toBe(1);

    // a day later the configuration is due, but its download fails: the old one still works
    configUp.value = false;
    clock.advance(24 * 3600_000);
    const failed = await source.poll(clock.ctx);
    expect(configRequests()).toBe(2);
    expect(failed.itemCount).toBe(first.itemCount);
    expect(clock.logs.at(-1)).toMatch(/configuration refresh failed, keeping the old one/);

    // not tried again on every poll, only an hour after the failure
    clock.advance(59 * 60_000);
    expect((await source.poll(clock.ctx)).itemCount).toBe(first.itemCount);
    expect(configRequests()).toBe(2);
    configUp.value = true;
    clock.advance(60_000);
    await source.poll(clock.ctx);
    expect(configRequests()).toBe(3);
    expect(clock.logs.at(-1)).toMatch(/configuration loaded/);
  });

  it("fails while it never had a configuration", async () => {
    const clock = pollContext("2026-12-06T09:00:00Z");
    const { configRequests } = feed(clock.now, { value: false });
    const source = createMivSource();
    await expect(source.poll(clock.ctx)).rejects.toThrow(/MIV configuration: .*503/);
    // and asks again on the next poll: there is nothing to fall back on
    clock.advance(120_000);
    await expect(source.poll(clock.ctx)).rejects.toThrow(/MIV configuration/);
    expect(configRequests()).toBe(2);
  });
});
