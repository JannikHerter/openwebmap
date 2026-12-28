import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { keepLabelDirections, MAPLIBRE_FILE } from "./maplibre-label-direction.ts";

/**
 * MapLibre's own `updateLineLabels`, which works out in every frame where the letters of a tile's
 * labels go: from the installed file with our change. In a context of its own, because MapLibre
 * marks Object and the like.
 */
function mapLibresUpdateLineLabels(): (...args: unknown[]) => void {
  const code = keepLabelDirections(readFileSync(MAPLIBRE_FILE, "utf8"));
  const [, name] =
    /function ([\w$]+)\([\w$,]+\)\{let [\w$]+=[\w$]+\?[\w$]+\.textSizeData:/.exec(code) ?? [];
  const script = code.replace(/\bexport ?\{[^{}]*\};/, "").replaceAll("import.meta.url", '""');
  return runInNewContext(`${script}\n${name}`, { performance, TextDecoder });
}
const updateLineLabels = mapLibresUpdateLineLabels();

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A tile with one label on a straight road through the middle of the screen, from south to north. */
function roadLabel(letters: number) {
  const row = {
    anchorX: 0,
    anchorY: 0,
    glyphStartIndex: 0,
    numGlyphs: letters,
    lineStartIndex: 0,
    lineLength: 2,
    segment: 0,
    lineOffsetX: 0,
    lineOffsetY: 0,
    writingMode: 0,
    hidden: 0,
    size: 52,
    _pos1: 0,
  };
  const labels = { length: 1, get: () => ({ ...row, _structArray: labels }) };
  let drawn: number[] = [];
  const bucket = {
    textSizeData: { kind: "constant", layoutSize: 24 },
    glyphOffsetArray: { getoffsetX: (i: number) => (i - (letters - 1) / 2) * 0.1 },
    // y points down in a tile
    lineVertexArray: { getx: () => 0, gety: (i: number) => (i === 0 ? 0.8 : -0.8) },
    text: {
      placedSymbolArray: labels,
      dynamicLayoutVertexArray: {
        clear: () => (drawn = []),
        emplaceBack: (_x: number, _y: number, angle: number) => drawn.push(angle),
      },
      dynamicLayoutVertexBuffer: { updateData: () => {} },
    },
  };
  /** Draws a frame with the map turned by `degrees`: whether the name reads up the road (north). */
  return (degrees: number) => {
    const [sin, cos] = [Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)];
    const camera = {
      projection: "mercator",
      zoom: 0,
      width: 512,
      height: 512,
      cameraToCenterDistance: 1,
      worldSize: 8192, // one unit of the tile is one of the screen's
      modelViewProjectionMatrix: [cos, -sin, 0, 0, -sin, -cos, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    };
    const tile = { wrap: 0, canonical: { x: 0, y: 0, z: 0 }, key: "0" };
    updateLineLabels(
      bucket,
      camera,
      camera,
      true,
      IDENTITY,
      IDENTITY,
      true, // laid out on the map, not on the screen
      true, // text-keep-upright
      true,
      tile,
      [0, 0],
      undefined,
    );
    expect(drawn).toHaveLength(letters * 4);
    return Math.sin(drawn[0] ?? 0) < 0;
  };
}

for (const [what, letters] of [
  ["a name", 5],
  ["a single letter", 1],
] as const)
  test(`${what} on the road ahead keeps its direction while the map turns a little`, () => {
    const readsNorth = roadLabel(letters);
    // drawn for the first time: whatever reads from left to right
    expect(readsNorth(-5)).toBe(roadLabel(letters)(-19));
    const first = readsNorth(-5);
    expect(roadLabel(letters)(5)).toBe(!first);
    for (const degrees of [5, -5, 19, 0, 19]) expect(readsNorth(degrees)).toBe(first);
    // it would read clearly upside down: turned over, and kept that way
    expect(readsNorth(21)).toBe(!first);
    for (const degrees of [5, -5, -19]) expect(readsNorth(degrees)).toBe(!first);
    expect(readsNorth(-21)).toBe(first);
  });
