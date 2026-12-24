import type { Random } from "../sim/random.ts";
import { type Country, makeCountry, type Town } from "../world/country.ts";
import type { Roads, Spot, Way } from "../world/roads.ts";

/** A seed's country with what drives need and its days don't have. */
export interface DrivingCountry {
  roads: Roads;
  towns: Town[];
  /** The road beside the motorway, from one exit to the next. */
  frontage: Way;
  /** Roads along the river, not joined except by the bridge at their north end. */
  banks: { west: Way; east: Way };
  /** Dead ends with room to park, off the old roads. */
  carParks: Way[];
}

/** `Way`s of the additions count from here: the country's own stay below. */
const FIRST_ID = 9000;
const RIVER = 9000;
const NORTH = 2500;

/**
 * The country of `random.fork("country")`, untouched, and additions from a stream of their own:
 * days must stay the same to the last byte. Tunnels only where a drive is about one: in a tunnel
 * no position arrives.
 */
export function makeDrivingCountry(random: Random, tunnels: boolean): DrivingCountry {
  const country = makeCountry(random.fork("country"));
  const more = random.fork("driving country");
  const nodes = [...country.roads.nodes];
  let ways = [...country.roads.ways];
  const node = (x: number, y: number) => nodes.push([x, y]) - 1;
  const at = (n: number | undefined) => nodes[n as number] as Spot;
  const way = (line: number[], details: Partial<Way>): Way => {
    const middle = (at(line[0])[0] + at(line.at(-1))[0]) / 2;
    const made: Way = {
      id: FIRST_ID + ways.length,
      nodes: line,
      roadClass: "tertiary",
      use: "road",
      oneWay: false,
      names: [],
      country: middle < 0 ? "NL" : "DE",
      ...details,
    };
    ways.push(made);
    return made;
  };

  // four ramps an exit: off and on eastbound, off and on westbound (country.ts)
  const ramps = ways.filter((w) => w.use === "ramp");
  const exit = more.int(0, 2);
  const [off, on] = [ramps[exit * 4 + 4] as Way, ramps[exit * 4 + 1] as Way];
  const [begins, ends] = [at(on.nodes.at(-1)), at(off.nodes[0])];
  const gap = more.between(18, 32);
  const beside = motorwayNodes(country).filter((n) => at(n)[0] > begins[0] && at(n)[0] < ends[0]);
  const frontage = way(
    [
      on.nodes[0] as number,
      node(begins[0], begins[1] - gap),
      ...beside.map((n) => node(at(n)[0], at(n)[1] - gap)),
      node(ends[0], ends[1] - gap),
      // below the ramp, which swings out here
      node(ends[0] + 300, at(off.nodes.at(-1))[1] - 10),
      off.nodes.at(-1) as number,
    ],
    { names: ["Parallelstraße"], limit: 70 },
  );

  const oldRoad = (x: number, y: number) =>
    nodes.findIndex((spot) => spot[0] === x && Math.abs(spot[1] - y) < 210);
  const half = more.between(28, 50);
  const bank = (side: 1 | -1) => {
    const x = RIVER + side * half;
    const line = [oldRoad(RIVER + side * 500, NORTH), node(x + side * 40, NORTH - 250)];
    for (let y = NORTH - 500; y >= 900; y -= 300) line.push(node(x + more.between(-5, 5), y));
    return way(line, { roadClass: "unclassified", names: ["Uferweg"], limit: 50 });
  };
  const banks = { west: bank(-1), east: bank(1) };

  const carParks: Way[] = [];
  for (const y of [NORTH, -3000])
    for (const x of [-9500, -6000, -1500, 3500, 7500, 12_500]) {
      const from = oldRoad(x, y);
      const away = Math.sign(-y) * more.between(50, 90);
      const [x0, y0] = at(from);
      const row = node(x0 + 8, y0 + away);
      carParks.push(
        way([from, row, node(x0 + 8 + more.between(30, 70), y0 + away * 1.1)], {
          roadClass: "service_other",
        }),
      );
    }

  if (tunnels) {
    const lengthOf = (w: Way) => Math.abs(at(w.nodes[0])[0] - at(w.nodes.at(-1))[0]);
    const long = (w: Way) => lengthOf(w) > 800 && lengthOf(w) < 2600 && !w.bridge;
    const chosen = [country.eastbound, country.westbound].flatMap((side) => {
      const inside = side.filter((w) => long(w) && w.nodes.every((n) => Math.abs(at(n)[0]) < 13e3));
      return inside.length ? [more.pick(inside)] : [];
    });
    ways = ways.map((w) => (chosen.includes(w) ? { ...w, tunnel: true } : w));
  }
  return { roads: { nodes, ways }, towns: country.towns, frontage, banks, carParks };
}

/** Eastbound, west to east. */
const motorwayNodes = (country: Country) => [
  ...new Set(country.eastbound.flatMap((way) => way.nodes)),
];
