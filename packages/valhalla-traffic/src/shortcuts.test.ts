import { describe, expect, it } from "vitest";
import { encodeGraphId, tileKeyOf } from "./graph-id.ts";
import { GraphTile, USE_CONSTRUCTION } from "./graph-tile.ts";
import { type EdgeSpeeds, recoverShortcut, ShortcutIndex, type TileLookup } from "./shortcuts.ts";
import { graphTile, type TestEdge } from "./testing.ts";

const TILE = encodeGraphId({ level: 0, tileId: 3106, id: 0 });
const node = (id: number) => encodeGraphId({ level: 0, tileId: 3106, id });
const edge = (id: number) => encodeGraphId({ level: 0, tileId: 3106, id });

/**
 * A motorway A(0) – B(1) – C(2) – D(3) in both directions, with a shortcut A→D and D→A,
 * and a side road at B that must not be taken for the shortcut.
 *
 * Edge indexes (edges are stored per node, in this order):
 *   A: 0 A→B, 1 A⇒D (shortcut)
 *   B: 2 B→A, 3 B→C, 4 B→E (side road)
 *   C: 5 C→B, 6 C→D
 *   D: 7 D→C, 8 D⇒A (shortcut)
 *   E: 9 E→B
 */
function motorway(
  overrides: { bc?: Partial<TestEdge>; side?: Partial<TestEdge> } = {},
): TileLookup {
  const road = { classification: 0, use: 0 };
  const tile = graphTile(TILE, [
    [
      { ...road, endNode: node(1), oppIndex: 0, length: 1000, speed: 120, superseded: 1 },
      { ...road, endNode: node(3), oppIndex: 1, length: 3000, isShortcut: true, shortcut: 1 },
    ],
    [
      { ...road, endNode: node(0), oppIndex: 0, length: 1000, speed: 120 },
      { ...road, endNode: node(2), oppIndex: 0, length: 1000, speed: 120, ...overrides.bc },
      {
        classification: 4,
        use: 0,
        endNode: node(4),
        oppIndex: 0,
        length: 1000,
        speed: 50,
        ...overrides.side,
      },
    ],
    [
      { ...road, endNode: node(1), oppIndex: 1, length: 1000, speed: 120 },
      { ...road, endNode: node(3), oppIndex: 0, length: 1000, speed: 120 },
    ],
    [
      { ...road, endNode: node(2), oppIndex: 1, length: 1000, speed: 120, superseded: 1 },
      { ...road, endNode: node(0), oppIndex: 1, length: 3000, isShortcut: true, shortcut: 1 },
    ],
    [
      {
        classification: 4,
        use: 0,
        endNode: node(1),
        oppIndex: 2,
        length: 1000,
        speed: 50,
        ...overrides.side,
      },
    ],
  ]);
  const parsed = GraphTile.fromBuffer(tile);
  return (key) => (key === TILE ? parsed : undefined);
}

describe("recoverShortcut", () => {
  it("finds the regular edges of a shortcut in driving order, in both directions", () => {
    const tiles = motorway();
    expect(recoverShortcut(tiles, edge(1))).toEqual([edge(0), edge(3), edge(6)]);
    expect(recoverShortcut(tiles, edge(8))).toEqual([edge(7), edge(5), edge(2)]);
  });

  it("returns undefined for a regular edge", () => {
    expect(recoverShortcut(motorway(), edge(3))).toBeUndefined();
  });

  it("gives up when no edge continues the shortcut (as Valhalla does)", () => {
    // B→C has another road class: the walk stops at B
    expect(recoverShortcut(motorway({ bc: { classification: 1 } }), edge(1))).toBeUndefined();
  });

  it("gives up when the edges are longer than the shortcut", () => {
    expect(recoverShortcut(motorway({ bc: { length: 1500 } }), edge(1))).toBeUndefined();
  });
});

describe("ShortcutIndex", () => {
  // the side road at B is under construction: B has two roads that can form a shortcut, the
  // only kind of node Valhalla contracts
  const graph = () => motorway({ side: { use: USE_CONSTRUCTION } });
  const index = () => new ShortcutIndex([TILE], graph());
  /** Live speeds by edge (0 = closed), as the columns the index takes. */
  const speeds = (...rows: [number, number][]): EdgeSpeeds => {
    rows.sort((a, b) => a[0] - b[0]);
    return {
      ids: Float64Array.from(rows, (r) => r[0]),
      speedKph: Float64Array.from(rows, (r) => r[1]),
    };
  };
  const live = (...ids: number[]) => speeds(...ids.map((id): [number, number] => [id, 50]));

  it("looks up shortcuts only for the edges with live data, once", () => {
    const i = index();
    expect(i.stats).toMatchObject({ tiles: 1, shortcuts: 0, edgesLookedUp: 0 });
    // C→D is the last edge of A⇒D: found by walking back C → B → A
    expect([...i.shortcutSpeeds(live(edge(6))).ids]).toEqual([edge(1)]);
    expect(i.stats).toMatchObject({
      edgesLookedUp: 1,
      edgesCovered: 1,
      shortcuts: 1,
      baseEdges: 3,
    });
    i.shortcutSpeeds(live(edge(6), edge(3)));
    expect(i.stats).toMatchObject({ edgesLookedUp: 2, shortcuts: 1 });
  });

  it("finds the shortcut over each edge of a chain, in its direction", () => {
    const i = index();
    for (const e of [0, 3, 6]) expect([...i.shortcutSpeeds(live(edge(e))).ids]).toEqual([edge(1)]);
    for (const e of [7, 5, 2]) expect([...i.shortcutSpeeds(live(edge(e))).ids]).toEqual([edge(8)]);
  });

  it("doesn't put roads that can't form a shortcut under one", () => {
    expect(index().shortcutSpeeds(live(edge(4), edge(9))).ids.length).toBe(0);
  });

  it("walks back only through nodes Valhalla contracts", () => {
    // a drivable side road at B: Valhalla wouldn't build A⇒D over B. Its first edge still
    // finds it (at A, where it begins); the edges behind B don't
    const i = new ShortcutIndex([TILE], motorway());
    expect([...i.shortcutSpeeds(live(edge(0))).ids]).toEqual([edge(1)]);
    expect(i.shortcutSpeeds(live(edge(3))).ids.length).toBe(0);
  });

  it("closes a shortcut when one of its edges is closed, only in that direction", () => {
    expect(index().shortcutSpeeds(speeds([edge(3), 0]))).toEqual(speeds([edge(1), 0]));
  });

  it("keeps the travel time: live speed where there is one, the edge's own speed elsewhere", () => {
    // B→C at 40 km/h: 1 km at 120 + 1 km at 40 + 1 km at 120 = 1/120 + 1/40 + 1/120 h
    const found = index().shortcutSpeeds(speeds([edge(3), 40]));
    const hours = 1 / 120 + 1 / 40 + 1 / 120;
    expect([...found.ids]).toEqual([edge(1)]);
    expect(found.speedKph[0]).toBeCloseTo(3 / hours, 6);
  });

  it("ignores live edges that no shortcut covers", () => {
    expect(index().shortcutSpeeds(speeds([edge(4), 10])).ids.length).toBe(0);
    const elsewhere = encodeGraphId({ level: 2, tileId: 753001, id: 3 });
    expect(index().shortcutSpeeds(speeds([elsewhere, 10])).ids.length).toBe(0);
  });

  it("ignores edge ids past the end of their tile (another graph build)", () => {
    const past = encodeGraphId({ level: 0, tileId: 3106, id: 10 });
    expect(index().shortcutSpeeds(speeds([past, 0])).ids.length).toBe(0);
    expect(index().tiles()).toEqual([{ tileKey: TILE, edgeCount: 10 }]);
  });

  it("closes the extract with the index", () => {
    let closed = 0;
    new ShortcutIndex([TILE], motorway(), { close: () => closed++, release: () => {} }).close();
    expect(closed).toBe(1);
  });

  it("skips tiles above level 1 (they have no shortcuts)", () => {
    const level2 = encodeGraphId({ level: 2, tileId: 753001, id: 0 });
    expect(new ShortcutIndex([level2], motorway()).stats.tiles).toBe(0);
    expect(tileKeyOf(edge(1))).toBe(TILE);
  });
});
