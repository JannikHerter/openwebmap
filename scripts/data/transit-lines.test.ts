import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildTransitLines } from "./build-transit-lines.ts";
import { type Chain, orientChains } from "./transit-lines.ts";

it("keeps the first traversal's direction at a cycle, a closed way and a competing branch", () => {
  const a = 5_000_000_000;
  const b = a + 1;
  const c = a + 2;
  const d = a + 2 ** 32; // different nodes even when their low 32 bits match
  const chain = (from: number, to: number, lines: number[]): Chain => ({
    from,
    to,
    lines,
    coords: [from, 0, to, 0],
  });
  const chains = [
    chain(a, b, [1, 2]),
    chain(c, b, [2]),
    chain(a, c, [1, 2]),
    chain(b, b, [2]),
    chain(b, d, [3]),
    chain(c, d, [2, 3]),
  ];
  orientChains(chains);
  expect(chains).toEqual([
    chain(a, b, [1, 2]),
    chain(b, c, [2]),
    chain(c, a, [1, 2]),
    chain(b, b, [2]),
    chain(b, d, [3]),
    chain(d, c, [2, 3]), // c → a was visited before b → c
  ]);
});

it("emits the same ordered features when ways carry several modes and masters follow routes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "transit-lines-"));
  try {
    const relations = join(dir, "relations.opl");
    const ways = join(dir, "ways.opl");
    const nodes = join(dir, "nodes.opl");
    const lines = join(dir, "lines.geojsonl");
    const stops = join(dir, "stops.geojsonl");
    const x = 6_000_000_001;
    const y = x + 2 ** 32;
    const z = x + 2;
    await writeFile(
      relations,
      [
        `r1 Ttype=route,route=tram,ref=T%20%11 Mw${x}@,w${y}@backward,w${z}@`,
        `r2 Ttype=route,route=tram,ref=T11,colour=#000 Mw${x}@,w${x}@backward`,
        `r3 Ttype=route,route=tram,ref=T2,colour=red,name=Two Mw${y}@hail_and_ride`,
        `r4 Ttype=route,route=train,ref=ICE%20%7 Mw${x}@,w${y}@,w${z}@`,
        `r5 Ttype=route,route=bus,ref=42 Mw${y}@forward,w99@`,
        `r6 Ttype=route,route=ferry,name=Boåt Mw${z}@route_variant`,
        "r7 Ttype=route_master,name=Tram%20%Line Mr1@,r2@",
        `r8 Ttype=route,route=tram,ref=T2,colour=red,name=Elsewhere Mw${x}@platform`,
      ].join("\r\n"),
    );
    // Middle way first. Both neighbours face backwards and disagree on the coordinates
    // of their joins. The middle way's copy wins at both ends of the rail chain.
    await writeFile(
      ways,
      [
        `w${x} Nn7000000002x2.12345671y50,n7000000003x3y50`,
        `w${y} Nn11294967297x4y50,n99xy,n7000000003x3.1y50`,
        `w${z} Nn7000000002x2.1y50,n7000000001x-0.0000005y0.0000005`,
        "w99 Nn12xy,n13x4y50",
      ].join("\n"),
    );
    await writeFile(
      nodes,
      "n1 Trailway=station,name=Köln%20%Hbf\u2028B x1 y2\nn2 Trailway=halt x2 y3",
    );

    await buildTransitLines(relations, ways, nodes, lines, stops);
    const feature = (minzoom: number, coordinates: number[][], properties: object) =>
      JSON.stringify({
        type: "Feature",
        tippecanoe: { minzoom },
        geometry: { type: "LineString", coordinates },
        properties,
      });
    const a = [0, 0.000001];
    const b = [2.123457, 50];
    const c = [3, 50];
    const d = [4, 50];
    const tram = { g: "urban", m: "tram", ref: "T11", c: "#000000", cd: "#666666", tc: "#ffffff" };
    expect(await readFile(lines, "utf8")).toBe(
      [
        feature(5, [a, b, c, d], { g: "rail", ld: 1, refs: "ICE7", n: 1 }),
        feature(10, [a, b, c], { ...tram, o: 0, n: 1, name: "Tram Line" }),
        feature(10, [[3.1, 50], d], {
          g: "urban",
          m: "tram",
          ref: "T2",
          c: "#ff0000",
          cd: "#ff0000",
          tc: "#000000",
          o: -0.5,
          n: 2,
          name: "",
        }),
        feature(10, [[3.1, 50], d], { ...tram, o: 0.5, n: 2, name: "Tram Line" }),
        feature(12, [d, [3.1, 50]], { g: "bus", refs: "42", n: 1 }),
        feature(8, [[2.1, 50], a], { g: "ferry", refs: "Boåt", n: 1 }),
        "",
      ].join("\n"),
    );
    expect(await readFile(stops, "utf8")).toBe(
      `${JSON.stringify({
        type: "Feature",
        tippecanoe: { minzoom: 9 },
        geometry: { type: "Point", coordinates: [1, 2] },
        properties: { kind: "station", name: "Köln Hbf\u2028B" },
      })}\n`,
    );

    // The scratch database is removed both after success and after an input failure.
    await rm(ways);
    await expect(buildTransitLines(relations, ways, nodes, lines, stops)).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await readdir(dir)).sort()).toEqual([
      "lines.geojsonl",
      "nodes.opl",
      "relations.opl",
      "stops.geojsonl",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
