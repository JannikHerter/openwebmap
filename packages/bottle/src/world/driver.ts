import type { Position } from "@openwebmap/shared";
import type { Owner, Scheduled } from "../sim/kernel.ts";
import { Phone } from "../sim/phone.ts";
import type { Random } from "../sim/random.ts";
import type { Trip } from "./plan.ts";
import { type Edge, lonLat, metres, type Spot, spotOf } from "./roads.ts";
import { placeOn, project } from "./router.ts";
import { SITE, type World } from "./world.ts";

const MIN = 60_000;
/** A closure the feeds have told of for this long is known to the app (5 min feed, 3 min app). */
const KNOWN_MS = 14 * MIN;
const TICK_S = 2;

/** The road under a line the app shows. */
interface Way {
  line: Spot[];
  lengthM: number;
  /** Edges with where on the line they begin and end (m). */
  edges: Array<{ edge: Edge; from: number; to: number }>;
}

/**
 * Somebody who looks a route up on their phone and drives it, as fast as the roads allow at that
 * time, following the line on the screen. They do what a person would: press "Try again", wait,
 * drive on when the phone says nothing.
 */
export class Driver implements Owner {
  readonly name: string;
  alive = true;
  readonly phone: Phone;
  private readonly world: World;
  private readonly trip: Trip;
  private readonly random: Random;
  private way: Way | undefined;
  private shape: unknown;
  private alongM = 0;
  private spot: Spot;
  private readonly to: Spot;
  private driveBegan = 0;
  private next: Scheduled | undefined;

  constructor(world: World, trip: Trip) {
    this.world = world;
    this.trip = trip;
    this.name = trip.id;
    this.random = world.kernel.random.fork(`driver ${trip.id}`);
    const { nodes } = world.country.roads;
    this.spot = nodes[trip.from] as Spot;
    this.to = nodes[trip.to] as Spot;
    world.network.distance.set(trip.id, 30);
    this.phone = new Phone(world.around, {
      name: trip.id,
      origin: `https://${SITE}`,
      mobile: trip.mobile,
      at: lonLat(this.spot),
    });
  }

  failed(error: unknown): void {
    throw error;
  }

  /** Lets the steps of a plan happen one after the other, each when its time has come. */
  begin(): void {
    const steps = this.live();
    const go = async () => {
      const { value, done } = await steps.next();
      if (done) return;
      this.next = this.world.kernel.after(value, this, "goes on", () => {
        this.world.kernel.between.push(go);
      });
    };
    this.world.kernel.between.push(go);
  }

  stop(): void {
    this.alive = false;
    if (this.next) this.next.cancelled = true;
    this.phone.close();
  }

  private async *live(): AsyncGenerator<number> {
    const { world, phone, trip } = this;
    const { rules, kernel } = world;
    const [lon, lat] = lonLat(this.to);
    await phone.open(`/?dir=;${lon},${lat}&names=|Home&mode=auto`);
    yield 1500;
    // where from? "Your location"
    await phone.click("Start", "[role=combobox]");
    yield 700;
    await phone.click("Your location", "[role=option]");
    // a route, sooner or later
    let waited = 0;
    for (; !this.shown(); waited++) {
      if (waited > 30) {
        const calm = kernel.now - world.calmSince();
        rules.check(
          "a-route-is-found",
          calm < 2 * MIN,
          trip.id,
          () => `${trip.id} got no route in ${waited * 5} s: ${phone.text().slice(0, 300)}`,
        );
        if (calm >= 2 * MIN || waited > 360) return this.leave();
      }
      if (waited % 4 === 3) await phone.click("Try again");
      yield 5000;
    }
    rules.check("a-route-is-found", true, trip.id, String);
    yield 4000;
    await this.look();
    this.planned();
    yield this.random.between(3, 25) * 1000;
    if (!(await phone.click("Start", "button"))) {
      rules.check(
        "driving-can-start",
        world.kernel.now - world.calmSince() < MIN,
        trip.id,
        () => `${trip.id} finds no Start: ${phone.text().slice(0, 300)}`,
      );
      return this.leave();
    }
    rules.check("driving-can-start", true, trip.id, String);
    this.driveBegan = kernel.now;
    await this.look();
    const usual = this.way ? (this.way.lengthM / 30) * 3.6 : 0;
    let stuck = 0;
    for (;;) {
      yield TICK_S * 1000;
      const seconds = (kernel.now - this.driveBegan) / 1000;
      await this.troubles(seconds);
      await this.look();
      const drove = this.drive(TICK_S);
      stuck = drove ? 0 : stuck + TICK_S;
      const on = (what: string) =>
        trip.troubles.some(
          (t) => t.what === what && t.afterS <= seconds && seconds < t.afterS + t.forS,
        );
      // a phone in the pocket gets no positions, one in a tunnel neither
      if (!on("tunnel") && !on("hidden")) {
        const wobble = (n: number) => n + this.random.between(-3, 3);
        const [longitude, latitude] = lonLat([wobble(this.spot[0]), wobble(this.spot[1])]);
        await phone.move({ longitude, latitude, speed: drove / TICK_S, accuracy: 6 });
      }
      if (metres(this.spot, this.to) < 60 && !drove) {
        yield 6000;
        const text = phone.text();
        const last = trip.troubles.some(
          (t) => seconds < t.afterS + t.forS + 60 && seconds > t.afterS,
        );
        rules.check(
          "arrival-is-noticed",
          last || /You have arrived/.test(text),
          trip.id,
          () => `${trip.id} is there, the app says: ${text.slice(0, 300)}`,
        );
        return this.leave();
      }
      if (stuck > 20 * 60 || seconds > usual * 3 + 3600) {
        const calm = kernel.now - world.calmSince() > 5 * MIN && !trip.troubles.length;
        rules.check(
          "drives-end",
          !calm,
          trip.id,
          () =>
            `${trip.id} doesn't get there: ${stuck} s standing, ${Math.round(metres(this.spot, this.to))} m away, the app says ${phone.text().slice(0, 300)}`,
        );
        return this.leave();
      }
    }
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
    this.stop();
  }

  private async troubles(seconds: number): Promise<void> {
    for (const { what, afterS, forS } of this.trip.troubles) {
      const now = seconds >= afterS && seconds < afterS + TICK_S;
      const over = seconds >= afterS + forS && seconds < afterS + forS + TICK_S;
      if (what === "offline" && (now || over)) await this.phone.connection(over);
      if (what === "hidden" && (now || over)) await this.phone.show(over);
    }
  }

  /** The route on the screen. */
  private shown(): Position[] | undefined {
    const { map } = this.phone;
    // biome-ignore lint/suspicious/noExplicitAny: GeoJSON of the page
    const features: any[] = map?.sources?.get("owm-routes")?.data?.features ?? [];
    return features.find((f) => f.properties.selected)?.geometry.coordinates;
  }

  /** Follows another line when the app shows one that the car is on. */
  private async look(): Promise<void> {
    const shape = this.shown();
    if (!shape || shape === this.shape) return;
    const way = this.wayOf(shape.map(spotOf));
    const here = project(way.line, this.spot);
    if (here.distanceM > 40) return;
    this.shape = shape;
    this.way = way;
    this.alongM = here.along * way.lengthM;
    if (this.driveBegan) this.takesClosedRoad("after a new route");
  }

  private wayOf(line: Spot[]): Way {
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
    const calm =
      kernel.now - Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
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
    const calm =
      now - Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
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
      this.standsBefore(ahead.edge);
      return 0;
    }
    const speed = truth.speed(on.edge.key, kernel.now) / 3.6;
    const metresOn = Math.min(left, speed * seconds);
    this.alongM += metresOn;
    this.spot = placeOn(way.line, this.alongM / way.lengthM);
    return metresOn;
  }

  /** In front of barriers: the app should have known. */
  private standsBefore(edge: Edge): void {
    const { world, phone, trip } = this;
    const { truth, kernel, rules } = world;
    const known = truth.closures.some(
      (c) => truth.closes(c).includes(edge.key) && world.steady(c, kernel.now, KNOWN_MS) === true,
    );
    if (!known) return;
    const calm =
      kernel.now - Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
    const heard = [...phone.said, phone.text()].some((s) => /clos|passable/i.test(s));
    rules.check(
      "warned-before-the-barrier",
      heard ||
        calm < KNOWN_MS ||
        trip.troubles.length > 0 ||
        kernel.now - this.driveBegan < 4 * MIN,
      `${this.name}|${edge.key}`,
      () =>
        `${this.name} stands before ${rules.road(edge.key)}, known to be closed for ${KNOWN_MS / MIN} minutes, and wasn't told`,
    );
  }
}
