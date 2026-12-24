import type { Position } from "@openwebmap/shared";
import type { Random } from "../sim/random.ts";
import { type Edge, type Graph, lonLat, metres, type Spot, spotOf } from "../world/roads.ts";
import { placeOn } from "../world/router.ts";
import type { AppRoute, Mode } from "./app.ts";
import type { DrivingCountry } from "./country.ts";
import { Line, NoDrive, Path, type Roadbook, turnOf } from "./path.ts";

/** One drive before it is driven. */
export interface Trip {
  mode: Mode;
  waypoints: Position[];
  route: AppRoute;
  myLocation: boolean;
  path: Path;
}

/** Where drives are drawn from. */
export interface Setting {
  country: DrivingCountry;
  graph: Graph;
  roads: Roadbook;
  random: Random;
  ask(waypoints: Position[], mode: Mode, towards?: number): Promise<AppRoute | undefined>;
}

/** A house or a shop beside a road. */
interface Place {
  pin: Position;
  edge: Edge;
  along: number;
}

/** Valhalla's maneuver types: turns, exits, arrival. */
const TURNS = new Set([9, 10, 11, 14, 15, 16]);
const EXITS = new Set([20, 21]);
/** Seconds the router may say for a drive: with halts it takes 10 to 30 minutes. */
const [SHORTEST_S, LONGEST_S] = [420, 1500];

const need = (ok: unknown, why: string): void => {
  if (!ok) throw new NoDrive(why);
};

/** Draws one drive of a kind; `NoDrive` when this draw doesn't give one. */
class Draw {
  private readonly s: Setting;
  private readonly random: Random;
  private readonly mode: Mode;

  constructor(setting: Setting, mode: Mode = "auto") {
    this.s = setting;
    this.random = setting.random;
    this.mode = mode;
  }

  private readonly usable = (e: Edge) =>
    this.mode === "auto" ? e.car : this.mode === "bicycle" ? e.bike : e.foot;
  private readonly inTown = (e: Edge) =>
    e.way.roadClass === "residential" || e.way.names[0] === "Hauptstraße";
  private readonly anywhere = (e: Edge) =>
    e.way.roadClass !== "motorway" && e.way.use === "road" && !e.way.private;

  private place(where: (e: Edge) => boolean): Place {
    const { random } = this;
    const fits = (e: Edge) => this.usable(e) && where(e) && e.lengthM > 60;
    const edge = random.pick(this.s.graph.edges.filter(fits));
    return this.beside(edge, random.between(0.15, 0.85));
  }

  private beside(edge: Edge, along: number): Place {
    const { random } = this;
    const [x, y] = placeOn(edge.shape, along);
    const [p, q] = [placeOn(edge.shape, along - 0.01), placeOn(edge.shape, along + 0.01)];
    const off = (random.between(5, 13) * (random.chance(0.7) ? 1 : -1)) / metres(p, q);
    // most often on the right-hand side
    return { edge, along, pin: lonLat([x + (q[1] - p[1]) * off, y - (q[0] - p[0]) * off]) };
  }

  private async line(points: Position[]): Promise<Line> {
    const route = await this.s.ask(points, this.mode);
    if (!route || route.hasFerry) throw new NoDrive("no way");
    return new Line(route);
  }

  /** The shown route of a drive, and nothing driven yet. */
  private async show(points: Position[], shortestS = SHORTEST_S): Promise<Path> {
    const line = await this.line(points);
    const { timeS } = line.route;
    need(timeS > shortestS && timeS < LONGEST_S, "too short or too long");
    return new Path(line, this.s.roads);
  }

  /** Standing at some of the junctions on the path, as at traffic lights. */
  private lights(path: Path, share: number, longestS = 60): number {
    let atM = 0;
    let count = 0;
    for (const { b, lengthM, motorway } of path.pieces) {
      atM += lengthM;
      if (motorway || this.s.roads.from(b).length < 3 || !this.random.chance(share)) continue;
      const [stopM, seconds] = [atM - 4, this.random.int(8, longestS)];
      if (stopM <= 5 || path.halts.some((h) => Math.abs(h.atM - stopM) < 30)) continue;
      path.halts.push({ atM: stopM, seconds });
      count++;
    }
    return count;
  }

  private trip(path: Path, waypoints: Position[], myLocation = true): Trip {
    return { mode: this.mode, waypoints, route: path.shown.route, myLocation, path };
  }

  private shopping = () => this.random.int(30, 150);

  /** The shown route from `fromM` on, with its stops. */
  private onTheRoute(path: Path, fromM = 0, toM = path.shown.lengthM): Path {
    let at = fromM;
    for (const stop of path.shown.stops) {
      if (stop <= fromM || stop > toM) continue;
      path.along(at, stop).visit(this.shopping());
      at = stop;
    }
    return path.along(at, toM);
  }

  /** Another answer of the router, as the app would lead on after a new route. */
  private onAnother(path: Path, line: Line): Path {
    let at = 0;
    for (const stop of [...line.stops, line.lengthM]) {
      const cut = line.slice(at, stop);
      path.drive([...cut.slice(0, 1).map((p) => p.a), ...cut.map((p) => p.b)]);
      if (stop < line.lengthM) path.visit(this.shopping());
      at = stop;
    }
    return path;
  }

  // --- the kinds ---------------------------------------------------------------------------

  async plain(motorway: boolean): Promise<Trip> {
    const { random } = this;
    const [from, to] = [
      this.place(motorway ? this.inTown : this.anywhere),
      this.place(this.inTown),
    ];
    const { shown } = await this.show([from.pin, to.pin]);
    const { hasHighway, maneuvers, lengthM } = shown.route;
    need(hasHighway === motorway, "the other kind of road");
    const longest = Math.max(...maneuvers.map((m) => m.lengthM));
    if (motorway) need(longest > lengthM / 3, "little motorway");
    else need(lengthM < 15_000, "mostly country roads");
    const there = random.chance(0.35) ? await this.wayTo(from, shown) : undefined;
    const path = this.onTheRoute(there ?? new Path(shown, this.s.roads));
    this.lights(path, 0.15);
    return this.trip(path, [from.pin, to.pin], !there);
  }

  /** The trip was looked up for another start than where the car is: first the way there. */
  private async wayTo(start: Place, shown: Line): Promise<Path | undefined> {
    const near = (e: Edge) => metres(e.shape[0] as Spot, spotOf(start.pin)) < 2000;
    for (let draw = 0; draw < 20; draw++) {
      try {
        const car = this.place((e) => this.anywhere(e) && near(e));
        const way = await this.line([car.pin, start.pin]);
        const path = this.onAnother(new Path(shown, this.s.roads), way);
        if (way.lengthM > 200 && !path.pieces.some((p) => p.on || p.motorway)) return path;
      } catch (error) {
        if (!(error instanceof NoDrive)) throw error;
      }
    }
    return undefined;
  }

  async stops(): Promise<Trip> {
    const n = this.random.int(1, 3);
    const places = Array.from({ length: n + 2 }, () => this.place(this.anywhere).pin);
    const path = this.onTheRoute(await this.show(places));
    this.lights(path, 0.12);
    return this.trip(path, places);
  }

  /** The way to a stop and on from it share a road. `turnsEarly`: the driver turns too soon first. */
  async outAndBack(turnsEarly: boolean): Promise<Trip> {
    const { random } = this;
    const places = [this.place(this.anywhere), this.place(this.anywhere), this.place(this.inTown)];
    const pins = places.map((p) => p.pin);
    const path = await this.show(pins);
    const { shown } = path;
    const [stopM] = shown.stops as [number];
    const sharedM = sharedAround(shown, stopM);
    need(sharedM > (turnsEarly ? 300 : 150), "no shared road");
    if (turnsEarly) {
      const turnM = stopM - random.between(60, 150);
      const againM = Math.max(stopM - sharedM, turnM - random.between(120, 500));
      path.along(0, turnM).halt(4).along(turnM, againM).halt(random.int(4, 20));
      this.onTheRoute(path, againM);
    } else this.onTheRoute(path);
    this.lights(path, 0.1);
    return this.trip(path, pins);
  }

  async closeStops(): Promise<Trip> {
    const { random } = this;
    const [from, first, to] = [this.anywhere, this.inTown, this.anywhere].map((w) => this.place(w));
    const { edge, along, pin } = first as Place;
    const farther = along + (random.between(20, 90) / edge.lengthM) * (random.chance(0.5) ? 1 : -1);
    need(farther > 0.05 && farther < 0.95, "beyond the street");
    const pins = [(from as Place).pin, pin, this.beside(edge, farther).pin, (to as Place).pin];
    const path = this.onTheRoute(await this.show(pins));
    this.lights(path, 0.1);
    return this.trip(path, pins);
  }

  /** A stop with parking off the road: on a way of its own, or on a yard no map has. */
  async carPark(mapped: boolean): Promise<Trip> {
    const { random, s } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    if (mapped) {
      const way = random.pick(s.country.carParks);
      const edge = s.graph.edges.find((e) => e.way === way && e.forward) as Edge;
      const pins = [from.pin, this.beside(edge, random.between(0.7, 0.95)).pin, to.pin];
      const path = this.onTheRoute(await this.show(pins));
      this.lights(path, 0.1);
      return this.trip(path, pins);
    }
    const beside = this.place((e) => this.anywhere(e) && e.lengthM > 250);
    const { edge, along } = beside;
    const [p, q] = [along - 0.01, along + 0.01].map((m) => placeOn(edge.shape, m)) as [Spot, Spot];
    const l = metres(p, q);
    const right: Spot = [(q[1] - p[1]) / l, (p[0] - q[0]) / l];
    const deep = random.between(35, 100);
    const [x, y] = placeOn(edge.shape, along);
    const yard: Spot = [x + right[0] * deep, y + right[1] * deep];
    const pins = [from.pin, lonLat(yard), to.pin];
    const path = await this.show(pins);
    const { shown } = path;
    const [stopM] = shown.stops as [number];
    need(metres(spotOf(pointAt(shown, stopM)), [x, y]) < 5, "another road is nearer");
    need(sharedAround(shown, stopM) < 5, "turns round at the stop");
    // the gate is a little before or behind the place where the router stops
    const gateM = stopM + random.between(-45, 45);
    const gate = pointAt(shown, gateM);
    const [gx, gy] = spotOf(gate);
    const inside: Spot = [gx + right[0] * (deep - 10), gy + right[1] * (deep - 10)];
    path
      .along(0, gateM)
      .drive([gate, lonLat(inside), lonLat(yard)], 12)
      .visit(this.shopping());
    path.drive([lonLat(yard), lonLat(inside), gate], 12).along(gateM);
    this.lights(path, 0.1);
    return this.trip(path, pins);
  }

  /** Straight on instead of turning off, then as the router says from there. */
  async missedTurn(exit: boolean): Promise<Trip> {
    const { random, s } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const pins = [from.pin, to.pin];
    if (!exit && random.chance(0.4)) pins.splice(1, 0, this.place(this.anywhere).pin);
    const path = await this.show(pins);
    const { shown } = path;
    const types = exit ? EXITS : TURNS;
    const turns = shown.route.maneuvers.filter(({ type, beginShapeIndex: i }) => {
      const m = (shown.cum[i] as number) / shown.lengthM;
      return types.has(type) && m > 0.1 && m < 0.8;
    });
    need(turns.length, "no turn to miss");
    const { beginShapeIndex: i } = random.pick(turns);
    const [before, node, after] = shown.shape.slice(i - 1, i + 2) as [Position, Position, Position];
    const arriving = s.roads.under(before, node);
    need(arriving, "no road");
    const [wrong] = s.roads
      .onward(arriving as Edge, this.usable)
      .filter(({ edge }) => String(lonLat(edge.shape[1] as Spot)) !== String(after));
    if (!wrong || wrong.turn > 80) throw new NoDrive("nowhere else to go");
    const onM = exit ? random.between(400, 1200) : random.between(70, 350);
    const astray = s.roads.straightOn(wrong.edge, 0, onM, this.usable);
    const turnM = shown.cum[i] as number;
    this.onTheRoute(path, 0, turnM).drive(astray);
    const left = pins.slice(1 + path.visits.length);
    const back = await this.line([astray.at(-1) as Position, ...left]);
    this.onAnother(path, back);
    need(path.pieces.filter((p) => !p.on).length, "wasn't wrong");
    this.lights(path, 0.12);
    return this.trip(path, pins);
  }

  /** Another way of the driver's own that comes back to the route; `via`: over that road. */
  async detour(via?: Edge[], leastM = 500): Promise<Trip> {
    const { random } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const pins = [from.pin, to.pin];
    const path = await this.show(pins);
    const over = via ? this.beside(random.pick(via), 0.5) : this.place(this.anywhere);
    const way = await this.line([from.pin, over.pin, to.pin]);
    path.drive(way.shape);
    const { pieces } = path;
    const offM = pieces.reduce((sum, p) => sum + (p.on ? 0 : p.lengthM), 0);
    const leaves = pieces.filter((p, i) => i && !p.on && pieces[i - 1]?.on).length;
    need(leaves === 1 && pieces[0]?.on && pieces.at(-1)?.on, "doesn't come back");
    need(offM > leastM && offM < 12_000, "hardly a detour");
    need(!pieces.some((p, i) => turnBack(p, pieces[i + 1]) || against(p)), "turns round");
    if (via) need(path.shown.route.hasHighway, "not on the motorway");
    this.lights(path, 0.12);
    return this.trip(path, pins);
  }

  /** On the motorway's frontage road while the route is on the motorway. */
  besideTheRoute(): Promise<Trip> {
    return this.detour(this.frontage(), 4000);
  }

  private frontage = () => {
    const { country, graph } = this.s;
    return graph.edges.filter((e) => e.way === country.frontage && e.car);
  };

  /** The route itself takes the road beside the motorway. */
  async alongTheMotorway(): Promise<Trip> {
    const { random } = this;
    const from = this.place(this.anywhere);
    const on = this.beside(random.pick(this.frontage()), random.between(0.3, 0.7));
    const path = await this.show([from.pin, on.pin]);
    const { frontage } = this.s.country;
    const onM = path.shown
      .slice(0, path.shown.lengthM)
      .filter(({ a, b }) => this.s.roads.under(a, b)?.way === frontage)
      .reduce((sum, { from, to }) => sum + to - from, 0);
    need(onM > 1500, "hardly beside it");
    this.onTheRoute(path);
    this.lights(path, 0.15);
    return this.trip(path, [from.pin, on.pin]);
  }

  /** Back along the route's own road for a while, and round again. */
  async turnsRound(): Promise<Trip> {
    const { random, s } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const path = await this.show([from.pin, to.pin]);
    const { shown } = path;
    const turnM = shown.lengthM * random.between(0.2, 0.7);
    const backM = turnM - random.between(150, 900);
    need(backM > 50, "before the start");
    const twoWay = shown.slice(backM, turnM).every(({ a, b }) => {
      const edge = s.roads.under(a, b);
      return edge && this.usable(edge.opposite) && edge.way.roadClass !== "motorway";
    });
    need(twoWay, "can't turn round here");
    path.along(0, turnM).halt(random.int(3, 8)).along(turnM, backM).halt(random.int(3, 40));
    path.along(backM);
    this.lights(path, 0.1);
    return this.trip(path, [from.pin, to.pin]);
  }

  async tunnel(): Promise<Trip> {
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const path = this.onTheRoute(await this.show([from.pin, to.pin]));
    const seconds = path.pieces
      .filter((p) => p.tunnel)
      .reduce((sum, p) => sum + (p.lengthM / p.kph) * 3.6, 0);
    need(seconds > 24 && seconds < 80, "no tunnel, or a long one");
    this.lights(path, 0.12);
    return this.trip(path, [from.pin, to.pin]);
  }

  async redLights(): Promise<Trip> {
    const [from, to] = [this.place(this.anywhere), this.place(this.inTown)];
    const path = this.onTheRoute(await this.show([from.pin, to.pin], 300));
    need(this.lights(path, 0.9, 100) > 5, "few junctions");
    return this.trip(path, [from.pin, to.pin]);
  }

  async jam(): Promise<Trip> {
    const { random } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const path = this.onTheRoute(await this.show([from.pin, to.pin]));
    need(path.shown.route.hasHighway, "no motorway");
    for (let jams = random.int(1, 2); jams > 0; jams--) {
      const fromM = path.lengthM * random.between(0.15, 0.75);
      const toM = Math.min(path.lengthM - 100, fromM + random.between(400, 1300));
      path.slow.push({ fromM, toM, kph: random.between(8, 22) });
      for (let m = fromM; m < toM; m += random.between(60, 220))
        path.halts.push({ atM: m, seconds: random.int(5, 45) });
    }
    this.lights(path, 0.1);
    return this.trip(path, [from.pin, to.pin]);
  }

  /** Past the door: parks farther on, or comes back. */
  async pastTheDestination(): Promise<Trip> {
    const { random, s } = this;
    const [from, to] = [this.place(this.anywhere), this.place(this.anywhere)];
    const path = this.onTheRoute(await this.show([from.pin, to.pin]));
    const [p, q] = path.shown.shape.slice(-2) as [Position, Position];
    const last = s.roads.under(p, q);
    if (!last) throw new NoDrive("no road");
    // (the end of the route is where the pin lies beside its edge, whichever direction that has)
    const along = [to.along, 1 - to.along].reduce((a, b) => {
      const off = (m: number) => metres(placeOn(last.shape, m), spotOf(q));
      return off(a) <= off(b) ? a : b;
    });
    need(metres(placeOn(last.shape, along), spotOf(q)) < 1, "ends elsewhere");
    const beyond = s.roads.straightOn(last, along, random.between(90, 500), this.usable);
    path.drive([q, ...beyond.slice(1)]);
    if (random.chance(0.6)) {
      path.halt(random.int(5, 30));
      this.onAnother(path, await this.line([beyond.at(-1) as Position, to.pin]));
    }
    this.lights(path, 0.1);
    return this.trip(path, [from.pin, to.pin]);
  }

  /** A stop on one bank and the destination right across the river, kilometres by road. */
  async acrossTheRiver(): Promise<Trip> {
    const { random, s } = this;
    const { west, east } = s.country.banks;
    const banks = random.chance(0.5) ? [west, east] : [east, west];
    const y = random.between(950, 1500);
    const [here, there] = banks.map((way) => {
      const fits = (e: Edge) => e.way === way && e.forward;
      const edge = s.graph.edges.find(fits) as Edge;
      let along = 0;
      while (along < 0.99 && placeOn(edge.shape, along)[1] > y) along += 0.002;
      return this.beside(edge, Math.min(along, 0.98));
    }) as [Place, Place];
    const pins = [this.place(this.anywhere).pin, here.pin, there.pin];
    const path = this.onTheRoute(await this.show(pins));
    this.lights(path, 0.1);
    return this.trip(path, pins);
  }

  /** On foot or by bike: straight there, with a stop, or a wrong turn. */
  slowly(): Promise<Trip> {
    const { random } = this;
    const what = random.next();
    if (what < 0.35) return this.missedTurn(false);
    if (what < 0.55) return this.stops();
    return this.plain(false);
  }
}

const against = ({ on }: { on?: { from: number; to: number } }) => !!on && on.to < on.from;

const turnBack = (p: { a: Position; b: Position }, next?: { b: Position }) =>
  !!next && turnOf(spotOf(p.a), spotOf(p.b), spotOf(next.b)) > 150;

function pointAt(line: Line, m: number): Position {
  const [piece] = line.slice(m, m + 1);
  return piece?.a ?? (line.shape.at(-1) as Position);
}

/** For how far the way to a place on a route and the way on from it are the same road (m). */
function sharedAround(line: Line, m: number): number {
  const i = line.cum.findIndex((c) => Math.abs(c - m) < 0.01);
  let k = 0;
  while (i - k > 0 && String(line.shape[i - k - 1]) === String(line.shape[i + k + 1])) k++;
  return m - (line.cum[i - k] as number);
}

type Kind = (s: Setting) => Promise<Trip>;

/** Every kind of drive; a seed takes the next one. */
export const KINDS: Record<string, Kind> = {
  "plain-town": (s) => new Draw(s).plain(false),
  "plain-motorway": (s) => new Draw(s).plain(true),
  stops: (s) => new Draw(s).stops(),
  "out-and-back": (s) => new Draw(s).outAndBack(false),
  "close-stops": (s) => new Draw(s).closeStops(),
  "car-park": (s) => new Draw(s).carPark(true),
  yard: (s) => new Draw(s).carPark(false),
  "missed-turn": (s) => new Draw(s).missedTurn(false),
  "missed-exit": (s) => new Draw(s).missedTurn(true),
  detour: (s) => new Draw(s).detour(),
  "turns-round": (s) => new Draw(s).turnsRound(),
  "turns-before-stop": (s) => new Draw(s).outAndBack(true),
  tunnel: (s) => new Draw(s).tunnel(),
  "frontage-off-route": (s) => new Draw(s).besideTheRoute(),
  "frontage-route": (s) => new Draw(s).alongTheMotorway(),
  lights: (s) => new Draw(s).redLights(),
  jam: (s) => new Draw(s).jam(),
  "past-destination": (s) => new Draw(s).pastTheDestination(),
  "across-river": (s) => new Draw(s).acrossTheRiver(),
  foot: (s) => new Draw(s, "pedestrian").slowly(),
  bike: (s) => new Draw(s, "bicycle").slowly(),
};
