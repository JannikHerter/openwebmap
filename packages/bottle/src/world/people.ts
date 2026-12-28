import type { Position } from "@openwebmap/shared";
import type { Owner, Scheduled } from "../sim/kernel.ts";
import { Phone } from "../sim/phone.ts";
import type { Random } from "../sim/random.ts";
import { type Planned, type Trip, toLocal, type Watch } from "./plan.ts";
import { type Edge, lonLat, metres, type Spot, spotOf } from "./roads.ts";
import { placeOn, project } from "./router.ts";
import { SITE, type World } from "./world.ts";

const MIN = 60_000;
/** A closure the feeds have told of for this long is known to the app (5 min feed, 3 min app). */
const KNOWN_MS = 14 * MIN;
/** … and for what our own router knows: navigation asks every two minutes. */
const ASKS_MS = 5 * MIN;
/** A turn-off this far ahead can be told and taken in time. */
const TURN_OFF_M = 1500;
const TICK_S = 2;

/** The road under a line the app shows. */
interface Way {
  line: Spot[];
  lengthM: number;
  /** Edges with where on the line they begin and end (m). */
  edges: Array<{ edge: Edge; from: number; to: number }>;
}

type Trouble = Trip["troubles"][number]["what"];
/** Troubles may overlap: one that ends doesn't end the other. */
const inTrouble = (all: Trip["troubles"], what: Trouble, seconds: number) =>
  all.some((t) => t.what === what && t.afterS <= seconds && seconds < t.afterS + t.forS);

/** Somebody with a phone: does one thing after the other, each when its time has come. */
abstract class Person implements Owner {
  readonly name: string;
  alive = true;
  readonly phone: Phone;
  protected readonly world: World;
  protected readonly random: Random;
  private next: Scheduled | undefined;

  constructor(world: World, id: string, mobile: boolean, at: Spot) {
    this.world = world;
    this.name = id;
    this.random = world.kernel.random.fork(`person ${id}`);
    world.network.distance.set(id, 30);
    this.phone = new Phone(world.around, {
      name: id,
      origin: `https://${SITE}`,
      mobile,
      at: lonLat(at),
    });
  }

  failed(error: unknown): void {
    throw error;
  }

  /** What they do; each value is how long they wait (ms). */
  protected abstract live(): AsyncGenerator<number>;

  begin(): void {
    const steps = this.live();
    const go = async () => {
      const { value, done } = await steps.next();
      this.phone.note();
      if (done) {
        this.leave();
        return;
      }
      this.next = this.world.kernel.after(value, this, "goes on", () => {
        this.world.kernel.between.push(go);
      });
    };
    this.world.kernel.between.push(go);
  }

  private leave(): void {
    const { rules } = this.world;
    for (const complaint of this.phone.complaints)
      rules.check(
        "no-errors-on-the-page",
        false,
        complaint.slice(0, 80),
        () => `${this.name}: ${complaint.slice(0, 600)}`,
      );
    rules.check("no-errors-on-the-page", true, this.name, String);
    this.alive = false;
    if (this.next) this.next.cancelled = true;
    this.phone.close();
  }

  /** Since when nothing in the world disturbs what the app can know. */
  protected calm(): number {
    const { world } = this;
    return Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
  }

  protected async *findsRoute(): AsyncGenerator<number, boolean> {
    const { world, phone } = this;
    const { rules, kernel } = world;
    // a route, sooner or later
    for (let waited = 0; !this.shown(); waited++) {
      if (waited > 30) {
        const calm = kernel.now - world.calmSince();
        rules.check(
          "a-route-is-found",
          calm < 2 * MIN,
          this.name,
          () => `${this.name} got no route in ${waited * 5} s: ${phone.text().slice(-400)}`,
        );
        if (calm >= 2 * MIN || waited > 360) return false;
      }
      if (waited % 4 === 3) await phone.click("Try again");
      yield 5000;
    }
    rules.check("a-route-is-found", true, this.name, String);
    return true;
  }

  protected async troubles(all: Trip["troubles"], seconds: number): Promise<void> {
    const { phone } = this;
    if (phone.online === inTrouble(all, "offline", seconds)) await phone.connection(!phone.online);
    if (phone.visible === inTrouble(all, "hidden", seconds)) await phone.show(!phone.visible);
  }

  /** What the app has put into one of the map's sources. */
  // biome-ignore lint/suspicious/noExplicitAny: GeoJSON of the page
  protected source(id: string): any[] {
    return this.phone.map?.sources?.get(id)?.data?.features ?? [];
  }

  /** The route on the screen. */
  protected shown(): Position[] | undefined {
    return this.source("owm-routes").find((f) => f.properties.selected)?.geometry.coordinates;
  }

  protected wayOf(line: Spot[]): Way {
    const { graph } = this.world;
    const matcher = this.world.matcher();
    const edges: Way["edges"] = [];
    let at = 0;
    for (const step of matcher.match(line, 6, "car", 6000)) {
      const edge = graph.byKey.get(step.edge.key) as Edge;
      edges.push({ edge, from: at, to: at + step.lengthM });
      at += step.lengthM;
    }
    let lengthM = 0;
    for (let i = 1; i < line.length; i++) lengthM += metres(line[i - 1] as Spot, line[i] as Spot);
    return { line, lengthM, edges };
  }
}

/** Looks up a drive for later: it must go round what is announced for then. */
export class Planner extends Person {
  private readonly plan: Planned;

  constructor(world: World, plan: Planned) {
    super(world, plan.id, false, world.country.roads.nodes[plan.from] as Spot);
    this.plan = plan;
  }

  protected async *live(): AsyncGenerator<number> {
    const { world, phone, plan } = this;
    const { truth, kernel, rules } = world;
    const at = (n: number) => lonLat(world.country.roads.nodes[n] as Spot).toReversed();
    const [from, to] = [at(plan.from), at(plan.to)].map(([lat, lon]) => `${lon},${lat}`);
    const when = new Date(plan.departs).toISOString();
    await phone.open(`/?dir=${from};${to}&names=Here|There&mode=auto&at=${when}`);
    const found = yield* this.findsRoute();
    if (!found) return;
    yield 20_000;
    const { now } = kernel;
    const way = this.wayOf((this.shown() ?? []).map(spotOf));
    const then: [number, number] = [plan.departs - 10 * MIN, plan.departs + 90 * MIN];
    const closures = truth.closures.filter(
      (c) => truth.announced(c, now, then) && truth.announced(c, now - KNOWN_MS, then),
    );
    const names = new Set(closures.flatMap((c) => truth.closes(c)));
    const over = way.edges.find((e) => e.to - e.from > 5 && names.has(e.edge.key));
    const said = /roadworks( site)? or closures? planned|passes it/.test(phone.text());
    rules.check(
      "planned-drive-knows-closures",
      !over || said || now - this.calm() < KNOWN_MS,
      this.name,
      () =>
        `${this.name} plans for ${when} and is led over ${rules.road((over as Way["edges"][number]).edge.key)}, announced to be closed then, without a word: ${phone.text().slice(-700)}`,
    );
  }
}

/** Leaves the map of the country open for hours: it must stay true. */
export class Watcher extends Person {
  private readonly watch: Watch;

  constructor(world: World, watch: Watch) {
    super(world, watch.id, false, [0, 0]);
    this.watch = watch;
  }

  protected async *live(): AsyncGenerator<number> {
    const { world, phone, watch } = this;
    const { truth, kernel, rules } = world;
    const [lon, lat] = lonLat([0, 0]);
    await phone.open(`/#map=10.2/${lat}/${lon}`);
    let undisturbed = kernel.now;
    const step = 30;
    for (let seconds = step; seconds <= watch.forS; seconds += step) {
      yield step * 1000;
      await this.troubles(watch.troubles, seconds);
      const { now } = kernel;
      if (watch.troubles.some((t) => t.afterS <= seconds && seconds < t.afterS + t.forS + step))
        undisturbed = now;
      // the app looks every minute, an answer may be a minute old
      if (now - undisturbed < 4 * MIN || now - this.calm() < KNOWN_MS) continue;
      const drawn = this.source("owm-events");
      for (const closure of truth.closures) {
        const steady = world.steady(closure, now, KNOWN_MS);
        if (steady === undefined) continue;
        const own = drawn.filter((f) =>
          String(f.properties.id).includes(world.feeds.idOf(closure)),
        );
        rules.check(
          "open-map-stays-true",
          own.some((f) => f.properties.blocking) === steady,
          `${this.name}|${closure.id}|${steady}`,
          () =>
            `the map of ${this.name}, open for ${Math.round(seconds / 60)} min, shows closure ${closure.id} ${steady ? "not" : "still"} as closed: ${JSON.stringify(own.map((f) => f.properties)).slice(0, 300)}`,
        );
      }
    }
  }
}

/**
 * Somebody who looks a route up on their phone and drives it, as fast as the roads allow at that
 * time, following the line on the screen. They do what a person would: press "Try again", wait,
 * drive on when the phone says nothing.
 */
export class Driver extends Person {
  private readonly trip: Trip;
  private way: Way | undefined;
  private shape: unknown;
  private alongM = 0;
  private spot: Spot;
  private readonly to: Spot;
  private driveBegan = 0;
  /** Seconds the app said when the route was looked up. */
  private promised: number | undefined;
  private switches = 0;
  /** The closed road the car stands before. */
  private barrier: Edge | undefined;

  constructor(world: World, trip: Trip) {
    const { nodes } = world.country.roads;
    super(world, trip.id, trip.mobile, nodes[trip.from] as Spot);
    this.trip = trip;
    this.spot = nodes[trip.from] as Spot;
    this.to = nodes[trip.to] as Spot;
  }

  protected async *live(): AsyncGenerator<number> {
    const { world, phone, trip } = this;
    const { rules, kernel } = world;
    const [lon, lat] = lonLat(this.to);
    await phone.open(`/?dir=;${lon},${lat}&names=|Home&mode=auto`);
    yield 1500;
    // where from? "Your location"
    await phone.click("Start", "[role=combobox]");
    yield 700;
    await phone.click("Your location", "[role=option]");
    const found = yield* this.findsRoute();
    if (!found) return;
    yield 4000;
    await this.look();
    this.planned();
    if (this.elsewhere()) return;
    yield this.random.between(3, 25) * 1000;
    if (!(await phone.click("Start", "button"))) {
      rules.check(
        "driving-can-start",
        world.kernel.now - world.calmSince() < MIN,
        trip.id,
        () => `${trip.id} finds no Start: ${phone.text().slice(0, 300)}`,
      );
      return;
    }
    rules.check("driving-can-start", true, trip.id, String);
    this.driveBegan = kernel.now;
    await this.look();
    const usual = this.way ? (this.way.lengthM / 30) * 3.6 : 0;
    let stuck = 0;
    // some phones first guess from a cell tower, some say nothing while the car stands
    let coarse = this.random.chance(0.25) ? this.random.int(1, 3) : 0;
    const quiet = this.random.chance(0.3);
    for (;;) {
      yield TICK_S * 1000;
      const seconds = (kernel.now - this.driveBegan) / 1000;
      await this.troubles(trip.troubles, seconds);
      await this.look();
      this.lookAhead();
      const drove = this.drive(TICK_S);
      stuck = drove ? 0 : stuck + TICK_S;
      const on = (what: Trouble) => inTrouble(trip.troubles, what, seconds);
      // a phone in the pocket gets no positions, one in a tunnel neither
      if (!on("tunnel") && !on("hidden") && !(quiet && !drove)) {
        const off = coarse-- > 0 ? 700 : 3;
        const wobble = (n: number) => n + this.random.between(-off, off);
        const [longitude, latitude] = lonLat([wobble(this.spot[0]), wobble(this.spot[1])]);
        await phone.move({ longitude, latitude, speed: drove / TICK_S, accuracy: 2 * off });
      }
      if (!drove && this.atTheEnd()) {
        this.judged(seconds);
        yield 6000;
        // (not the last turn's "You have arrived at your destination.")
        const text = phone.text(".nav-main");
        const last = trip.troubles.some(
          (t) => seconds < t.afterS + t.forS + 60 && seconds > t.afterS,
        );
        rules.check(
          "arrival-is-noticed",
          last || text === "You have arrived",
          trip.id,
          () => `${trip.id} is there, the app says: ${text.slice(0, 300)}`,
        );
        return;
      }
      const { barrier } = this;
      if (barrier && stuck >= ASKS_MS / 1000 && rules.knownFor(barrier.key) >= ASKS_MS) {
        const calm = kernel.now - this.calm();
        rules.check(
          "a-way-round-is-taken",
          calm < ASKS_MS + MIN || trip.troubles.length > 0 || !this.ahead.get(barrier.key),
          trip.id,
          () =>
            `${trip.id} stands before ${rules.road(barrier.key)} and could have gone round it, the app says ${phone.text().slice(0, 300)}`,
        );
        return;
      }
      if (stuck > 20 * 60 || seconds > usual * 3 + 3600) {
        const calm = kernel.now - this.calm() > 5 * MIN && !trip.troubles.length;
        rules.check(
          "drives-end",
          !calm,
          trip.id,
          () =>
            `${trip.id} doesn't get there: ${stuck} s standing, ${Math.round(metres(this.spot, this.to))} m away, the app says ${phone.text().slice(0, 300)}`,
        );
        return;
      }
    }
  }

  /** At the door, or where the route ends: the last metres may be private. */
  private atTheEnd(): boolean {
    const { way, spot, to } = this;
    const left = metres(spot, to);
    return left < 60 || (!!way && way.lengthM - this.alongM < 3 && left < 600);
  }

  /**
   * Roads ahead that the router has had closed for a while, and whether there was a way round
   * them that the car could still take in peace.
   */
  private lookAhead(): void {
    const { way, world, alongM, spot, to } = this;
    if (!way) return;
    for (const { edge, from } of way.edges) {
      if (from <= alongM || this.ahead.has(edge.key)) continue;
      if (world.rules.knownFor(edge.key) < ASKS_MS) continue;
      const round = world.matcher().way(spot, to) ?? [];
      // (the router also answers with a way that ends before the closure or begins behind it)
      const whole =
        round.length > 1 &&
        metres(round[0] as Spot, spot) < 30 &&
        metres(round.at(-1) as Spot, way.line.at(-1) as Spot) < 30;
      // where it leaves the way the car is on
      let [shared, furthest, leaves] = [0, alongM, false];
      for (const [i, p] of round.entries()) {
        const on = project(way.line, p);
        const at = on.along * way.lengthM;
        leaves = on.distanceM > 5 || at < furthest - 5;
        if (leaves) break;
        furthest = at;
        if (i) shared += metres(round[i - 1] as Spot, p);
      }
      this.ahead.set(
        edge.key,
        whole && leaves && shared > TURN_OFF_M && shared < from - alongM + 5,
      );
    }
  }
  private readonly ahead = new Map<string, boolean>();

  /** What the app promised against what it took, for the scoreboard of apps/truth. */
  private judged(took: number): void {
    const { world, way, trip, promised } = this;
    if (promised === undefined || !way) return;
    const { plan } = world.truth;
    const off = Math.abs(promised - took);
    const share = (is: (edge: Edge) => boolean) =>
      way.edges.reduce((sum, e) => sum + (is(e.edge) ? e.to - e.from : 0), 0) / way.lengthM;
    const [lon, lat] = lonLat(world.country.roads.nodes[trip.from] as Spot);
    world.judged.push({
      id: `bottle-${plan.seed}-${trip.id}`,
      kind: "drive-time",
      at: new Date(this.driveBegan).toISOString(),
      place: { country: "XX", lon, lat },
      question: { seed: plan.seed, trip: trip.id, from: trip.from, to: trip.to },
      answers: { today: promised },
      truth: { value: took, source: "bottle", method: "by-definition", heldOut: true },
      // the limits of apps/truth/src/check.ts
      verdict: { today: off > Math.max(took * 0.2, 15) ? "off" : "ok" },
      error: { today: (promised - took) / took },
      features: {
        hour: new Date(toLocal(this.driveBegan)).getUTCHours(),
        km: Math.round(way.lengthM / 1000),
        motorway: Math.round(share((e) => e.way.roadClass === "motorway") * 10) / 10,
        jammed:
          Math.round(share((e) => world.truth.jams.some((j) => j.edges.includes(e.key))) * 10) / 10,
        "new routes": this.switches,
        troubles: trip.troubles.map((t) => t.what).join(" ") || "none",
      },
    });
  }

  /** Follows another line when the app shows one that the car is on. */
  private async look(): Promise<void> {
    const shape = this.shown();
    if (!shape || shape === this.shape) return;
    const way = this.wayOf(shape.map(spotOf));
    const here = project(way.line, this.spot);
    // before the drive one walks to the car, and drives it to the first road
    if (here.distanceM > (this.driveBegan ? 40 : 500)) return;
    this.shape = shape;
    this.way = way;
    this.alongM = here.along * way.lengthM;
    if (!this.driveBegan) return;
    this.takesClosedRoad("after a new route");
    // now this way, now that way: nobody can drive like that
    this.world.rules.check(
      "the-route-stays",
      ++this.switches <= 6 || this.trip.troubles.length > 0,
      this.name,
      () => `${this.name} got ${this.switches} new routes on one drive`,
    );
  }

  /**
   * Behind a closure on the only road, the router begins the way at the nearest road that leads on,
   * perhaps kilometres away, or ends it there. Nobody can drive that, so the app has to say it.
   */
  private elsewhere(): boolean {
    const line = this.shown()?.map(spotOf);
    if (!line) return false;
    const start = metres(line[0] as Spot, this.spot);
    const end = metres(line.at(-1) as Spot, this.to);
    const far = start > 500 || end > 600;
    this.world.rules.check(
      "a-route-reaches-both-ends",
      !far || /The route (starts|ends) /.test(this.phone.text()),
      this.name,
      () =>
        `the way of ${this.name} starts ${Math.round(start)} m from the car and ends ${Math.round(end)} m from the door, without a word`,
    );
    return far;
  }

  /** A route planned now must not lead over a road known to be closed, unless the app says so. */
  private planned(): void {
    this.takesClosedRoad("when planned");
    const { world, way } = this;
    if (!way) return;
    // the time it promises, against what the roads allow now
    const { truth, kernel, rules } = world;
    const real = way.edges.reduce(
      (sum, { edge, from, to }) => sum + ((to - from) / truth.speed(edge.key, kernel.now)) * 3.6,
      0,
    );
    const minutes = /(?:(\d+) h )?(\d+) min/.exec(this.phone.text("#root"));
    if (!minutes) return;
    const said = (Number(minutes[1] ?? 0) * 60 + Number(minutes[2])) * 60;
    this.promised = said;
    const calm = kernel.now - this.calm();
    rules.check(
      "the-time-is-about-right",
      calm < 15 * MIN || (said > real * 0.6 - 120 && said < real * 1.5 + 180),
      this.name,
      () =>
        `${this.name}: the app says ${said / 60} min, the roads allow ${(real / 60).toFixed(1)}`,
    );
  }

  private takesClosedRoad(when: string): void {
    const { world, way } = this;
    const { truth, kernel, rules } = world;
    const now = kernel.now;
    if (!way) return;
    const calm = now - this.calm();
    const closed = truth.closures.filter((c) => world.steady(c, now, KNOWN_MS) === true);
    const names = new Set(closed.flatMap((c) => truth.closes(c)));
    const over = way.edges.filter(
      (e) => e.to > this.alongM + 50 && e.to - e.from > 5 && names.has(e.edge.key),
    );
    const warned = /passes it|The road may not be passable/.test(
      `${this.phone.text()} ${this.phone.said.join(" ")}`,
    );
    const at = this.trip.troubles.some((t) => t.what === "offline");
    rules.check(
      "no-route-over-a-closed-road",
      !over.length || warned || at || calm < KNOWN_MS,
      `${this.name}|${over[0]?.edge.key}`,
      () =>
        `${this.name} is led over ${rules.road((over[0] as Way["edges"][number]).edge.key)}, closed, ${when}, without a word`,
    );
  }

  /** Drives on for some seconds. Returns the metres. */
  private drive(seconds: number): number {
    const { way, world } = this;
    if (!way) return 0;
    const { truth, kernel } = world;
    const left = way.lengthM - this.alongM;
    if (left < 3) return 0;
    const on = way.edges.find((e) => this.alongM < e.to) ?? way.edges.at(-1);
    if (!on) return 0;
    const ahead = way.edges[way.edges.indexOf(on) + 1];
    const closed = truth.closed(kernel.now);
    if (
      ahead &&
      on.to - this.alongM < 60 &&
      closed.has(ahead.edge.key) &&
      !closed.has(on.edge.key)
    ) {
      this.barrier = ahead.edge;
      this.standsBefore(ahead.edge);
      return 0;
    }
    this.barrier = undefined;
    const speed = truth.speed(on.edge.key, kernel.now) / 3.6;
    const metresOn = Math.min(left, speed * seconds);
    this.alongM += metresOn;
    this.spot = placeOn(way.line, this.alongM / way.lengthM);
    return metresOn;
  }

  /** In front of barriers: the app should have known. */
  private standsBefore(edge: Edge): void {
    const { world, phone, trip } = this;
    const { kernel, rules } = world;
    const known = rules.knownFor(edge.key);
    if (known < ASKS_MS) return;
    const calm = kernel.now - this.calm();
    const heard = [...phone.said, phone.text()].some((s) => /clos|passable|report ahead/i.test(s));
    rules.check(
      "warned-before-the-barrier",
      heard || calm < ASKS_MS || trip.troubles.length > 0 || kernel.now - this.driveBegan < ASKS_MS,
      `${this.name}|${edge.key}`,
      () =>
        `${this.name} stands before ${rules.road(edge.key)}, closed in the router for ${Math.round(known / MIN)} minutes, and wasn't told`,
    );
  }
}
