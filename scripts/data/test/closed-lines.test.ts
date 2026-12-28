import { describe, expect, it } from "vitest";
import type { Position } from "../../../packages/shared/src/index.ts";
import { closedLines, readOpl } from "../closed-lines.ts";

/**
 * A small country "aa" in the ocean, 0 to 10 in both directions (hundredths of a degree), with its
 * neighbour "bb" to the east, an enclave of "bb" in it, and an area in the north-west that OSM calls
 * partially recognized. Its neighbour "cc" is to the south.
 */
const at = ([x, y]: Position) => `x${(-30 + x / 100).toFixed(4)} y${(20 + y / 100).toFixed(4)}`;
const AREA_TAGS = "boundary=administrative,admin_level=3,status=partially_recognized_state";

function region() {
  const nodes = new Map<string, number>();
  const ways: string[] = [];
  const relations: string[] = [];
  const node = (p: Position) => {
    const key = at(p);
    if (!nodes.has(key)) nodes.set(key, nodes.size + 1);
    return nodes.get(key) as number;
  };
  const way = (id: number, tags: string, ...points: Position[]) => {
    ways.push(`w${id} T${tags} N${points.map((p) => `n${node(p)}`).join()}`);
  };
  const country = (id: number, code: string, ...members: number[]) =>
    relations.push(
      `r${id} Tboundary=administrative,admin_level=2,ISO3166-1=${code} M${members.map((m) => `w${m}@outer`).join()}`,
    );
  const area = (id: number, name: string, ...members: number[]) =>
    relations.push(
      `r${id} Tname=${name},${AREA_TAGS} M${members.map((m) => `w${m}@outer`).join()}`,
    );
  way(1, "", [10, 0], [10, 5], [10, 10]); // aa | bb
  way(2, "", [10, 10], [0, 10], [0, 0]); // the coast
  way(3, "", [0, 0], [10, 0]); // aa | cc
  way(4, "", [6, 4], [8, 4], [8, 6], [6, 6], [6, 4]); // bb's enclave
  way(5, "", [1, 7], [3, 7], [3, 9], [1, 9], [1, 7]); // the area
  way(7, "", [10, 10], [20, 10], [20, 0], [10, 0]); // the rest of bb
  way(8, "", [10, 0], [10, -10], [0, -10], [0, 0]); // the rest of cc
  return {
    way,
    country,
    area,
    ways,
    text: () => [...[...nodes].map(([p, id]) => `n${id} T ${p}`), ...ways, ...relations].join("\n"),
  };
}

function standard() {
  const r = region();
  r.country(1, "AA", 1, 2, 3, 4);
  r.country(2, "BB", 1, 4, 7);
  r.country(3, "CC", 3, 8);
  r.area(4, "Northwest", 5);
  return r;
}
const closed = async (entries: string[], r = standard()) =>
  closedLines(entries, await readOpl([r.text()]));

/** Whether a route finds a way from one point to another without the closed ways. */
async function reach(
  entries: string[],
  r: ReturnType<typeof region>,
  from: Position,
  to: Position,
) {
  const osm = await readOpl([r.text()]);
  const without = new Set(closedLines(entries, osm).ways);
  const id = (p: Position) =>
    [...osm.nodes].find(([, q]) => `x${q[0].toFixed(4)} y${q[1].toFixed(4)}` === at(p))?.[0];
  const seen = new Set([id(from)]);
  for (const n of seen)
    for (const [way, nodes] of osm.ways)
      if (way >= 100 && !without.has(way) && nodes.includes(n as number))
        for (const next of nodes) seen.add(next);
  return seen.has(id(to));
}

describe("closed areas", () => {
  /** Roads west to east through the area, and one that goes round it. */
  const roads = () => {
    const r = standard();
    r.way(100, "highway=trunk", [0.5, 8], [1.5, 8]);
    r.way(101, "highway=primary", [1.5, 8], [2, 8], [2.5, 8]);
    r.way(102, "highway=trunk", [2.5, 8], [3.5, 8]);
    r.way(103, "highway=residential", [0.5, 8], [0.5, 6], [3.5, 6], [3.5, 8]);
    return r;
  };

  it("leaves no way in, out or through, but the roads beside and inside it", async () => {
    const outside: [Position, Position] = [
      [0.5, 8],
      [3.5, 8],
    ];
    const inside: [Position, Position] = [
      [1.5, 8],
      [2.5, 8],
    ];
    expect((await closed(["aa:1"], roads())).ways).toEqual([100, 102]);
    expect(await reach(["aa:1"], roads(), ...outside)).toBe(true);
    expect(await reach(["aa:1"], roads(), outside[0], inside[0])).toBe(false);
    expect(await reach(["aa:1"], roads(), inside[1], outside[1])).toBe(false);
    expect(await reach(["aa:1"], roads(), ...inside)).toBe(true);
    // only through the area
    const r = roads();
    r.ways.splice(
      r.ways.findIndex((w) => w.startsWith("w103")),
      1,
    );
    expect(await reach(["aa:1"], r, ...outside)).toBe(false);
  });

  it("cuts one of two roads that meet on the line itself, and ferries", async () => {
    const r = standard();
    r.way(100, "highway=trunk", [0.5, 8], [1, 8]);
    r.way(101, "highway=trunk", [1, 8], [1.5, 8]);
    r.way(102, "route=ferry", [2, 8], [2, 12]);
    const { ways } = await closed(["aa:1"], r);
    expect(ways).toHaveLength(2);
    expect(ways).toContain(102);
  });

  it("cuts a road that only runs over a corner, without a node inside", async () => {
    const r = roads();
    r.way(104, "route=ferry", [0.5, 8.4], [1.6, 9.5]);
    r.way(105, "highway=path", [0.5, 9], [0.9, 9.5]);
    expect((await closed(["aa:1"], r)).ways).toEqual([100, 102, 104]);
  });

  it("cuts a road from node to node of the line, but not one along it", async () => {
    const r = roads();
    r.way(104, "highway=track", [3, 8], [2, 9]); // across, both ends on the same side
    r.way(105, "highway=track", [3, 9], [1, 9]); // along
    r.way(106, "highway=track", [0.5, 9.5], [1, 9]); // only to the line
    const { ways } = await closed(["aa:1"], r);
    expect(ways).toContain(104);
    expect(ways).not.toContain(105);
    expect(ways).not.toContain(106);
  });

  it("stops when nothing crosses the line: then the reading went wrong", async () => {
    const none = "no roads or ferries over the line";
    await expect(closed(["aa:1"])).rejects.toThrow(`aa:1, Northwest: ${none}`);
    await expect(closed(["aa-bb:1"])).rejects.toThrow(`aa-bb:1: ${none}`);
    // each line on its own: the border has a road, the enclave hasn't
    const r = standard();
    r.way(100, "highway=trunk", [9, 8], [11, 8]);
    await expect(closed(["aa-bb:1"], r)).rejects.toThrow(`aa-bb:1, enclave 1: ${none}`);
  });

  it("stops when OSM has more or fewer areas than somebody last saw", async () => {
    await expect(closed(["aa:2"])).rejects.toThrow(/has 1 areas .* in "aa", not 2/);
    const none = region();
    none.country(1, "AA", 1, 2, 3);
    await expect(closed(["aa:1"], none)).rejects.toThrow(/has 0 areas/);
  });

  it("stops when an outline has a gap", async () => {
    const r = region();
    r.country(1, "AA", 1, 2, 3);
    r.way(6, "", [4, 1], [5, 1], [5, 2]);
    r.area(4, "Open", 6);
    await expect(closed(["aa:1"], r)).rejects.toThrow("the outline of Open has a gap");
    const missing = region();
    missing.country(1, "AA", 1, 2, 3, 99);
    await expect(closed(["aa:1"], missing)).rejects.toThrow("way 99 is missing");
  });
});

describe("closed borders", () => {
  const roads = () => {
    const r = standard();
    r.way(100, "highway=trunk", [9, 8], [11, 8]); // to bb
    r.way(101, "highway=trunk", [5, 1], [5, -1]); // to cc
    r.way(102, "highway=trunk", [5, 5], [7, 5], [9, 5]); // through the enclave
    r.way(103, "highway=primary", [7, 3], [7, 5]); // into it
    r.way(104, "highway=trunk_link", [7, 7], [7, 5]);
    return r;
  };

  it("closes the border to one neighbour only, with its enclaves", async () => {
    const { ways, countries } = await closed(["aa-bb:1"], roads());
    expect(ways).toEqual([100, 102, 103, 104]);
    expect(countries).toEqual(["aa", "bb", "cc"]);
    expect((await closed(["aa-cc:0"], roads())).ways).toEqual([101]);
  });

  it("goes by the border a road crosses where three countries meet, not by the nearest one", async () => {
    // bb's border begins at [10, 0], cc's ends there
    const r = standard();
    r.way(100, "highway=trunk", [9.9, 0.3], [11, -0.7]); // over bb's border, its middle nearer to cc's
    r.way(101, "highway=trunk", [9.7, 0.1], [10.8, -0.9]); // over cc's
    r.way(102, "highway=trunk", [9, 0], [9, 3]); // from a node on cc's
    r.way(103, "highway=primary", [7, 3], [7, 5]); // into the enclave
    expect((await closed(["aa-bb:1"], r)).ways).toEqual([100, 103]);
    expect((await closed(["aa-cc:0"], r)).ways).not.toContain(100);
    expect((await closed(["aa-cc:0"], r)).ways).toContain(101);
  });

  it("leaves the enclaves' larger roads open where the entry says so", async () => {
    expect((await closed(["aa-bb:1:trunk:1"], roads())).ways).toEqual([100, 103]);
    expect((await closed(["aa-bb:1:primary:1"], roads())).ways).toEqual([100]);
    // a road that became larger in OSM must not open another enclave unnoticed
    await expect(closed(["aa-bb:1:trunk:0"], roads())).rejects.toThrow(
      "the line of 1 enclaves, not 0",
    );
    await expect(closed(["aa-bb:1:motorway:1"], roads())).rejects.toThrow("of 0 enclaves, not 1");
  });

  it("stops when the neighbour's outline has a gap: a road there would stay open", async () => {
    const r = region();
    r.way(11, "", [10, 0], [10, 3]);
    r.way(12, "", [10, 3], [10, 6]);
    r.way(13, "", [10, 6], [10, 10]);
    r.country(1, "AA", 11, 12, 13, 2, 3);
    r.country(2, "BB", 11, 13, 7);
    r.way(100, "highway=trunk", [9, 1], [11, 1]);
    r.way(101, "highway=trunk", [9, 4], [11, 4]);
    await expect(closed(["aa-bb:0"], r)).rejects.toThrow("the outline of bb has a gap at node");
  });

  it("stops when an enclave came or went, or there is no border", async () => {
    await expect(closed(["aa-bb:0"])).rejects.toThrow('has 1 enclaves of "bb" in "aa", not 0');
    await expect(closed(["bb-cc:0"])).rejects.toThrow(/gap|no border/);
    await expect(closed(["aa-dd:0"])).rejects.toThrow('0 country relations of "dd"');
    for (const wrong of ["aa", "aa:1:trunk:1", "aa-bb:1:trunk", "aa-bb:1:path:1"])
      await expect(closed([wrong])).rejects.toThrow("is neither like");
  });
});

it("reads OPL in any pieces, with its escapes", async () => {
  const text =
    "n1 T x1.5 y-2\nw7 Thighway=path,name=a%20%b Nn1,n2\nr3 Tname=x%2c%y Mw7@inner,n1@label,w8@";
  const whole = await readOpl([text]);
  expect(await readOpl([...text])).toEqual(whole);
  expect(whole.nodes.get(1)).toEqual([1.5, -2]);
  expect(whole.ways.get(7)).toEqual([1, 2]);
  expect(whole.roads.get(7)).toBe("path");
  expect(whole.relations).toEqual([{ id: 3, tags: new Map([["name", "x,y"]]), ways: [7, 8] }]);
});
