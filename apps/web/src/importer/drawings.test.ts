import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, readFiles } from "./readFiles.ts";
import { fitting, type Line, MAX_POINTS, MAX_SHAPES, type Shape } from "./shapes.ts";

const FIXTURES = `${import.meta.dirname}/fixtures/drawings`;
const fixture = (name: string) => readFileSync(`${FIXTURES}/${name}`);
const read = (content: BlobPart, name = "x.gpx") =>
  readFiles([{ name, blob: new Blob([content]) }]);

const rounded = (points: [number, number][]) =>
  points.map((p) => p.map((d) => Number(d.toFixed(6))));
/** A shape as `expected.json` writes it. */
const asExpected = ({ name, lines, areas }: Shape) => ({
  name,
  lines: lines.map(({ points, heights }: Line) => ({
    points: rounded(points),
    ...(heights ? { heights: heights.map((h) => (Number.isNaN(h) ? null : h)) } : {}),
  })),
  areas: areas.map((rings) => rings.map(rounded)),
});

describe("the lines and areas of a file", () => {
  const expected = JSON.parse(fixture("expected.json").toString()) as Record<string, unknown>;
  it.each(Object.entries(expected))("reads %s", async (name, content) => {
    const { drawing = [], items, damaged } = await read(fixture(name), name);
    expect({
      drawing: drawing.map(asExpected),
      places: items.map((item) => item.name),
      damaged,
    }).toEqual(content);
  });

  it("has an expectation for every file", () => {
    const files = readdirSync(FIXTURES).filter((f) => f !== "expected.json");
    expect(files.toSorted()).toEqual(Object.keys(expected).toSorted());
  });

  it("knows a file by its content: many apps send one without a name or type", async () => {
    expect((await read(fixture("recording.gpx"), "document")).drawing).toHaveLength(2);
    expect((await read(fixture("shapes.kml"), "attachment.bin")).drawing).toHaveLength(4);
  });
});

describe("a file that is none, or means no good", () => {
  const nothing = { drawing: [], items: [] };
  it.each([
    ["empty", "", false],
    ["no map at all", "%PDF-1.7 …", false],
    ["a web page", "<!doctype html><html><body><p>404</p></body></html>", false],
    ["broken JSON", '{"type":"FeatureCollection","features":[', true],
    ["tags without an end", `<gpx>${"<trk>".repeat(100_000)}`, true],
    ["a GPX without anything", "<gpx></gpx>", false],
  ])("%s", async (_, content, damaged) => {
    expect(await read(content)).toMatchObject({ ...nothing, damaged });
  });

  it("collections in collections without end", async () => {
    const deep = `${'{"type":"GeometryCollection","geometries":['.repeat(5000)}${"]}".repeat(5000)}`;
    expect(await read(deep, "x.geojson")).toMatchObject(nothing);
  });

  it("a huge file is not read to its end", async () => {
    let asked = 0;
    const chunk = new TextEncoder().encode("<gpx>".padEnd(1_000_000));
    const stream = () =>
      new ReadableStream({
        pull(controller) {
          asked++;
          controller.enqueue(chunk);
        },
      });
    const blob = Object.assign(new Blob(["<gpx>"]), { stream });
    const { tooBig, drawing } = await readFiles([{ name: "x.gpx", blob }]);
    expect({ tooBig, drawing }).toEqual({ tooBig: true, drawing: [] });
    expect(asked).toBeLessThan(MAX_FILE_BYTES / chunk.length + 5);
  });

  it("more points and shapes than the app can show are left out, and it says so", async () => {
    // two in one place: the limit is for all files together
    const half = `<gpx><trk><trkseg>${'<trkpt lat="1" lon="1"/>'.repeat(MAX_POINTS * 0.6)}</trkseg></trk></gpx>`;
    const blob = new Blob([half]);
    const { drawing = [], tooBig } = await readFiles([
      { name: "a.gpx", blob },
      { name: "b.gpx", blob },
    ]);
    expect(drawing.map((s) => s.lines[0]?.points.length)).toEqual([
      MAX_POINTS * 0.6,
      MAX_POINTS * 0.4,
    ]);
    expect(tooBig).toBe(true);

    const line: Shape = { name: "", lines: [{ points: [[1, 1]] }], areas: [] };
    const room = { points: MAX_POINTS, shapes: MAX_SHAPES, cut: false };
    expect(fitting(Array(MAX_SHAPES + 1).fill(line), room)).toHaveLength(MAX_SHAPES);
    expect(room.cut).toBe(true);
    // half an outline is another area
    const area: Shape = { name: "", lines: [], areas: [[Array(5).fill([1, 1])]] };
    expect(fitting([area], { points: 4, shapes: 9, cut: false })).toEqual([]);
  }, 60_000);
});
