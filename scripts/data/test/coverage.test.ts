import { execFile } from "node:child_process";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { decodePolyline, encodePolyline } from "../../../packages/shared/src/polyline.ts";

const script = resolve(import.meta.dirname, "../check-coverage.py");
const python = (...args: string[]) => promisify(execFile)("python3", ["-I", ...args]);
const run = (...args: string[]) => python(script, ...args);
const config = async (...args: string[]) => JSON.parse((await run("--config", ...args)).stdout);
const twenty = "DE NL BE LU AT CH LI FR MC DK CZ PL AD BA HR HU ME RS SK SI".split(" ");

it("adds the trial to the original inputs only on request, importing shared dumps once", async () => {
  const trial = await config("--twenty");
  const live = await config();
  expect(live.OVERTURE_COUNTRIES).toEqual(twenty.slice(0, 7));
  expect(trial.OVERTURE_COUNTRIES).toEqual(twenty);
  expect(trial.TILES_BBOX).toBe("-7.0,41.2,24.2,58.1");
  for (const key of ["COUNTRY_RELATIONS", "GEOFABRIK_EXTRACTS", "PHOTON_COUNTRIES"]) {
    expect(trial[key].slice(0, live[key].length)).toEqual(live[key]);
  }
  expect(trial.GEOFABRIK_EXTRACTS.slice(7, 9)).toEqual(["europe/france", "europe/monaco"]);
  expect(trial.COUNTRY_RELATIONS.slice(7, 9)).toEqual([2202162, 1124039]);
  expect(new Set(trial.PHOTON_COUNTRIES).size).toBe(18);
  expect(trial.PHOTON_COUNTRIES).toContain("europe/france-monacco");
  expect(trial.PHOTON_COUNTRIES).toContain("europe/switzerland-liechtenstein");
  expect(trial.offline).toMatchObject(live.offline);
  const ids = Object.keys(trial.offline);
  expect(ids).toHaveLength(Object.keys(live.offline).length + 49);
  expect(ids.filter((id) => id.startsWith("fr-"))).toHaveLength(22);
  expect(ids.filter((id) => id.startsWith("pl-"))).toHaveLength(16);
});

async function serve(handler: RequestListener, test: (url: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    await test(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

it("checks both directions across 37 borders, elevations, missing paths and detours", async () => {
  // Give the fake router the country at each probe point, including border towns.
  const { stdout } = await python(
    "-c",
    `import json, runpy, sys
m = runpy.run_path(sys.argv[1])
points = [(p, code) for code, (_, a, b) in m["TRIPS"].items() for p in (a, b)]
points += [(p, code) for pair, ends in m["BORDERS"].items() for p, code in zip(ends, pair)]
print(json.dumps(points))`,
    script,
  );
  const probes: [number[], string][] = JSON.parse(stdout);
  const country = new Map(probes.map(([p, code]) => [p.join(), code]));
  const shapes = new Set<string>();
  await serve(
    async (req, res) => {
      let data = "";
      for await (const chunk of req) data += chunk;
      const body = JSON.parse(data);
      if (req.url === "/trace_attributes" && body.shape_match === "edge_walk") {
        shapes.add(body.encoded_polyline);
        const codes = decodePolyline(body.encoded_polyline, 6).map((p) => country.get(p.join()));
        if (codes.join() === "de,nl") codes.splice(1, 0, "be");
        const admins = codes.map((country_code) => ({ country_code }));
        return res.end(JSON.stringify({ admins }));
      }
      const points = body.locations.map(({ lon, lat }: { lon: number; lat: number }) => [lon, lat]);
      const shape = encodePolyline(points, 6);
      if (body.costing === "truck") {
        return res.writeHead(400).end(JSON.stringify({ error_code: 442, error: "No path" }));
      }
      if (points[0][0] === -4.486) {
        return res.writeHead(400).end(JSON.stringify({ error_code: 154, error: "Too far" }));
      }
      const length = body.elevation_interval === 100 ? 4 : 1632;
      const elevation = points[0][0] === 13.405 ? [20, -500] : [20, 21];
      const trip = { status: 0, legs: [{ shape, elevation }], summary: { length } };
      res.end(JSON.stringify({ trip }));
    },
    async (url) => {
      const failure = await run("--twenty", "--router", url, "--trace").catch((e) => e);
      expect(failure.code).toBe(1);
      expect(failure.stdout).toMatch(/ok +fr → ad route.*ok +ad → fr route/s);
      expect(failure.stderr.trim().split("\n")).toEqual([
        expect.stringMatching(/de route.*invalid route elevation/),
        expect.stringMatching(/de → nl.*unexpected countries: be/),
        expect.stringMatching(/Brest.*154/),
        expect.stringMatching(/Andorra la Vella.*442/),
        expect.stringMatching(/Ljubljana.*1632/),
      ]);
      expect(shapes.size).toBe(93); // The missing elevation fails before the trace.
    },
  );
});

it("checks the gateway's actual map extents, country results and versioned downloads", async () => {
  const trips = JSON.parse((await run("--trips", "all")).stdout);
  const { offline } = await config();
  const regions = Object.keys(offline).map((id) => ({
    id,
    ...offline[id],
    built: "v1",
    mapBytes: 1,
    routingBytes: 2,
    routingGzBytes: 1,
    searchBytes: 1,
    searchFormat: 2,
    poisBytes: 1,
  }));
  let gaps = false;
  const downloads = new Set<string>();
  await serve(
    async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "HEAD") {
        downloads.add(url.pathname);
        const size = url.pathname.endsWith(".tar") && !gaps ? 2 : 1;
        return res.writeHead(200, { "content-length": size }).end();
      }
      if (url.pathname === "/tiles/offline/regions.json") {
        const broken = [{ ...regions.at(-2), poisBytes: undefined }, regions.at(-1)];
        return res.end(JSON.stringify({ regions: gaps ? broken : regions }));
      }
      if (req.headers.range === "bytes=0-126") {
        const header = Buffer.alloc(127);
        header.write("PMTiles\x03");
        header.writeBigUInt64LE(127n, 56);
        header.writeBigUInt64LE(1n, 64);
        const terrain = url.pathname === "/tiles/terrain.pmtiles";
        header[99] = terrain ? 4 : 1;
        if (url.pathname === "/tiles/shields.pmtiles") {
          header[100] = 7;
          header[118] = 6; // The current builder sets the centre below the first populated zoom.
        }
        header[101] = terrain ? (gaps ? 11 : 12) : 15;
        const box = [-7, 41.2, gaps ? 15.1 : 24.2, 58.1];
        box.forEach((v, i) => {
          header.writeInt32LE(v * 1e7, 102 + i * 4);
        });
        return res.writeHead(206, { "content-range": "bytes 0-126/128" }).end(header);
      }
      if (url.pathname === "/api/route/route") {
        let data = "";
        for await (const chunk of req) data += chunk;
        const points = JSON.parse(data).locations.map(
          ({ lon, lat }: { lon: number; lat: number }) => [lon, lat],
        );
        const shape = encodePolyline(gaps ? points.reverse() : points, 6);
        const trip = { status: 0, legs: [{ shape }], summary: { length: 4 } };
        return res.end(JSON.stringify({ trip }));
      }
      const features = trips.map(({ at }: { at: number[] }, i: number) => ({
        properties: { countrycode: gaps ? "DE" : twenty[i] },
        geometry: { coordinates: at },
      }));
      res.end(JSON.stringify({ features }));
    },
    async (url) => {
      const check = () => run("--url", url, "--files");
      expect((await check()).stdout).toContain("ok    offline catalogue and files");
      expect(downloads.size).toBe(regions.length * 5);
      expect(downloads.has("/tiles/offline/luxembourg.v1.pois.pmtiles")).toBe(true);
      gaps = true;
      const failure = await check().catch((e) => e);
      expect(failure.code).toBe(1);
      expect(failure.stderr).toContain("do not cover");
      expect(failure.stderr).toContain("z0–11");
      expect(failure.stderr).toContain("li reverse");
      expect(failure.stderr).toContain("route misses");
      expect(failure.stderr).toContain("baden-wuerttemberg missing");
      expect(failure.stderr).toContain(`${regions.at(-2)?.id} incomplete`);
      expect(failure.stderr).toContain("reports 1 bytes, expected 2");
    },
  );
});
