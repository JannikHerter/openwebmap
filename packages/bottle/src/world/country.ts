import type { Random } from "../sim/random.ts";
import type { RoadClass, Roads, Spot, Way } from "./roads.ts";

/** Places people drive to and from. */
export interface Town {
  name: string;
  at: Spot;
  /** Nodes of its streets that are junctions. */
  doors: number[];
}

export interface Country {
  roads: Roads;
  towns: Town[];
  /** Ways of the motorway by carriageway, west to east. */
  eastbound: Way[];
  westbound: Way[];
}

const HALF = 20_000;
const EXITS = [-12_000, -3_000, 5_000, 14_000];
const NORTH = 2_500;
const SOUTH = -3_000;
const RIVER = 9_000;

const STREETS_DE = [
  "Hauptstraße",
  "Straße des 17. Juni",
  "An der Mühle",
  "Größe-Weg",
  "St.-Jürgen-Straße",
  "Ömer-İnönü-Platz",
  "Bahnhofstr.",
];
const STREETS_NL = [
  "Dorpsstraat",
  "’s-Gravenweg",
  "Van ’t Hoffstraat",
  "Coöperatieweg",
  "IJsbaan",
  "Burg. Jhr. van Holthestraat",
  "شارع السلام",
];

/**
 * A small country on both sides of a border: a motorway with four exits, an old main road north of
 * it and one to the south, three towns, a river with bridges and a ferry, an island nobody drives
 * to. The plan is always the same, the details (curves, one-way streets, missing pieces, how
 * far apart the carriageways are) come from the seed.
 */
export function makeCountry(random: Random): Country {
  const nodes: Spot[] = [];
  const ways: Way[] = [];
  let lastWay = 1000;
  const node = (x: number, y: number) => nodes.push([x, y]) - 1;
  const country = (x: number): "DE" | "NL" => (x < 0 ? "NL" : "DE");
  const way = (nodes: number[], roadClass: RoadClass, more: Partial<Way> = {}): Way => {
    const x = (nodesAt(nodes[0] as number)[0] + nodesAt(nodes.at(-1) as number)[0]) / 2;
    const made: Way = {
      id: ++lastWay,
      nodes,
      roadClass,
      use: "road",
      oneWay: false,
      names: [],
      country: country(x),
      ...more,
    };
    ways.push(made);
    return made;
  };
  const nodesAt = (n: number) => nodes[n] as Spot;

  // The motorway swings gently, both carriageways alike. A new way every 2 km or so: at the
  // border (another number and limit), at bridges, where somebody split it once.
  const swing = random.between(100, 350);
  const phase = random.between(0, 6);
  const curve = (x: number) => swing * Math.sin(x / 5200 + phase);
  const apart = random.between(11, 40);
  const special = new Set([
    0,
    RIVER - 150,
    RIVER + 150,
    ...EXITS.flatMap((x) => [x - 600, x + 600]),
  ]);
  const xs = [...special];
  for (let x = -HALF; x <= HALF; x += 500)
    if (![...special].some((s) => Math.abs(s - x) < 200)) xs.push(x);
  xs.sort((a, b) => a - b);
  const carriageway = (side: 1 | -1) => {
    // traffic keeps right: eastbound lies south
    const line = xs.map((x) => node(x, curve(x) - (side * apart) / 2));
    const cuts = new Set([0, xs.length - 1]);
    xs.forEach((x, i) => {
      if (special.has(x) || random.chance(0.25)) cuts.add(i);
    });
    const made: Way[] = [];
    const at = [...cuts].sort((a, b) => a - b);
    for (let i = 1; i < at.length; i++) {
      const [from, to] = [at[i - 1] as number, at[i] as number];
      const middle = ((xs[from] as number) + (xs[to] as number)) / 2;
      const inNl = middle < 0;
      const piece = line.slice(from, to + 1);
      made.push(
        way(side === 1 ? piece : piece.reverse(), "motorway", {
          oneWay: true,
          names: inNl ? ["A1", "E30"] : ["A 1", "E 30"],
          limit: inNl ? 100 : random.chance(0.3) ? "unlimited" : 120,
          lanes: 2,
          bridge: Math.abs(middle - RIVER) < 150,
        }),
      );
    }
    return { line, made };
  };
  const east = carriageway(1);
  const west = carriageway(-1);
  const on = (line: number[], x: number) => line[xs.indexOf(x)] as number;

  // The old roads north and south. The river: a movable bridge in the north, a ferry in the south.
  const crossings = new Map<string, number>();
  const oldRoad = (y: number, names: [string, string], roadClass: RoadClass) => {
    const bend = random.between(50, 200);
    const line: number[] = [];
    const where: number[] = [];
    for (let x = -HALF; x <= HALF; x += 500) {
      const n = node(x, y + bend * Math.sin(x / 2300 + phase));
      line.push(n);
      where.push(x);
      crossings.set(`${y}|${x}`, n);
    }
    let from = 0;
    for (let i = 1; i < line.length; i++) {
      const x = where[i] as number;
      const atRiver = x === RIVER + 500 || x === RIVER - 500;
      if (!atRiver && x !== 0 && i < line.length - 1 && !random.chance(0.15)) continue;
      const middle = (x + (where[from] as number)) / 2;
      const river = middle === RIVER;
      way(line.slice(from, i + 1), roadClass, {
        names: [names[country(middle) === "NL" ? 0 : 1]],
        ...(random.chance(0.9) && { limit: 80 }),
        ...(river && y === NORTH && { bridge: true }),
        ...(river && y === SOUTH && { use: "ferry" as const, names: ["Fähre"], limit: undefined }),
      });
      from = i;
    }
  };
  oldRoad(NORTH, ["N342", "B 65"], "primary");
  oldRoad(SOUTH, ["N18", "L 40"], "secondary");

  // A road over the motorway at every exit, without touching it, and four ramps
  for (const x of EXITS) {
    const north = crossings.get(`${NORTH}|${x}`) as number;
    const south = crossings.get(`${SOUTH}|${x}`) as number;
    const above = node(x, curve(x) + 160);
    const below = node(x, curve(x) - 160);
    const half = (a: number, b: number) =>
      node(x + random.between(-60, 60), (nodesAt(a)[1] + nodesAt(b)[1]) / 2);
    const ref = x < 0 ? `N${731 + EXITS.indexOf(x)}` : `K ${40 + EXITS.indexOf(x)}`;
    const names = { names: [ref], limit: 70 };
    way([north, half(north, above), above], "tertiary", names);
    way([above, below], "tertiary", { ...names, bridge: true });
    way([below, half(below, south), south], "tertiary", names);
    const ramp = (from: number, to: number) => {
      const [a, b] = [nodesAt(from), nodesAt(to)];
      const middle = node((a[0] + b[0]) / 2, a[1] * 0.35 + b[1] * 0.65 + (a[1] > b[1] ? -20 : 20));
      way([from, middle, to], "motorway", { use: "ramp", oneWay: true, limit: 60, lanes: 1 });
    };
    ramp(on(east.line, x - 600), below);
    ramp(below, on(east.line, x + 600));
    ramp(on(west.line, x + 600), above);
    ramp(above, on(west.line, x - 600));
  }

  // Towns: a crooked grid on the old roads
  const towns: Town[] = [];
  const town = (name: string, x0: number, roadY: number, up: 1 | -1) => {
    const [columns, rows, block] = [6, 5, 130];
    const grid: number[][] = [];
    const streets = x0 < 0 ? STREETS_NL : STREETS_DE;
    for (let r = 0; r < rows; r++) {
      grid.push([]);
      for (let c = 0; c < columns; c++) {
        const jitter = () => random.between(-25, 25);
        grid[r]?.push(
          node(x0 + 150 + c * block + jitter(), roadY + up * (160 + r * block) + jitter()),
        );
      }
    }
    const link = (a: number | undefined, b: number | undefined, name: string) => {
      if (a === undefined || b === undefined || random.chance(0.07)) return;
      way([a, b], "residential", {
        ...(random.chance(0.95) && { names: [name] }),
        ...(random.chance(0.8) && { limit: random.chance(0.6) ? 30 : 50 }),
        oneWay: random.chance(0.2),
      });
    };
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < columns; c++) {
        link(grid[r]?.[c], grid[r]?.[c + 1], streets[r % streets.length] as string);
        link(grid[r]?.[c], grid[r + 1]?.[c], streets[(c + 3) % streets.length] as string);
      }
    // two ways into town, never missing
    for (const [x, c] of [
      [x0, 0],
      [x0 + 1000, columns - 1],
    ] as const)
      way(
        [crossings.get(`${roadY}|${x}`) as number, grid[0]?.[c] as number, grid[1]?.[c] as number],
        "unclassified",
        { names: [streets[c] as string], limit: 50 },
      );
    // a farm behind a private road, and a dead end without a name
    const [px, py] = nodesAt(grid[rows - 1]?.[2] as number);
    way([grid[rows - 1]?.[2] as number, node(px + 40, py + up * 220)], "service_other", {
      private: true,
    });
    const doors = grid.flat();
    towns.push({ name, at: [x0 + 500, roadY + up * 420], doors });
  };
  town("Ootmarsveld", -11_500, NORTH, 1);
  town("Groß Süderbüren", 5_500, SOUTH, -1);
  town("Emsaue", 14_500, NORTH, 1);

  // An island: roads that lead nowhere else
  const island = [node(RIVER, -4_600), node(RIVER + 180, -4_700), node(RIVER + 60, -4_900)];
  way([island[0], island[1], island[2], island[0]] as number[], "residential", {
    names: ["Inselring"],
  });

  return { roads: { nodes, ways }, towns, eastbound: east.made, westbound: west.made };
}
