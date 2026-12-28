import type { World } from "./world.ts";

const MIN = 60_000;

export interface Violation {
  rule: string;
  /** UTC, ms. */
  at: number;
  what: string;
}

/**
 * What must hold on every day, whatever happens on it. The rules know the truth of the world and
 * look only at what a user, an operator or another service could see: the router's roads, the
 * answers of the APIs, the pages, the logs, who asked whom how often. They were written before
 * the past bugs of the backtest were looked at.
 *
 * Nobody can be right at once: `SETTLE_MS` is how long the services may take after a change, and
 * after the end of a trouble that touches the matter.
 */
/** The slowest feed is asked every 5 minutes; then matching, the write, a missed turn. */
const SETTLE_MS = 9 * MIN;
/** Whatever happens to a feed, what it said is forgotten by then. */
const FORGET_MS = 45 * MIN;

export class Rules {
  readonly violations: Violation[] = [];
  /** How often each rule was put to the test: a rule nobody tests proves nothing. */
  readonly checks = new Map<string, number>();
  private readonly known = new Set<string>();
  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** `subject`: what tells two violations of a rule apart; each is reported once. */
  check(rule: string, holds: boolean, subject: string, what: () => string): boolean {
    this.checks.set(rule, (this.checks.get(rule) ?? 0) + 1);
    if (holds) return true;
    const key = `${rule}|${subject}`;
    if (this.known.has(key)) return false;
    this.known.add(key);
    const { now } = this.world.kernel;
    this.violations.push({ rule, at: now, what: what() });
    this.world.kernel.note(`VIOLATION ${rule} ${subject}`);
    return false;
  }

  // --- the router's roads, every minute ------------------------------------------------------

  /** Since when an edge isn't as the truth has it. */
  private readonly wrong = new Map<string, number>();
  /** Since when the router has a road closed. */
  private readonly closedSince = new Map<string, number>();
  /** Roads that some report of the day is about. */
  private reported: Set<string> | undefined;

  /** How long the router has known that a road is closed, to the minute. */
  knownFor(key: string): number {
    return this.world.kernel.now - (this.closedSince.get(key) ?? this.world.kernel.now);
  }

  everyMinute(): void {
    const { world } = this;
    const { kernel, truth, router } = world;
    const { now } = kernel;
    if (!router) return;
    const speeds = router.liveSpeeds();
    const touched = (key: string) => (truth.edge(key).way.country === "DE" ? "autobahn" : "ndw");
    const calm = { autobahn: world.calmSince("autobahn"), ndw: world.calmSince("ndw") };
    const services = world.calmSince();
    const should = truth.closed(now);
    this.reported ??= new Set(truth.closures.flatMap((c) => truth.closes(c)));
    const { reported } = this;
    for (const edge of router.graph.edges) {
      if (!edge.car) continue;
      const { key } = edge;
      const live = speeds(edge);
      const closed = live === 0;
      const expected = should.has(key);
      const host = touched(key);
      const before = this.closedSince.has(key);
      if (!closed) this.closedSince.delete(key);
      else if (!before) this.closedSince.set(key, now);
      if (closed)
        this.check(
          "no-other-road-is-closed",
          reported.has(key),
          `${key}@${Math.floor(now / (60 * MIN))}`,
          () => `${this.road(key)} is closed in the router, and no report of the day is about it`,
        );
      if (closed === expected) {
        this.wrong.delete(key);
        this.check(expected ? "closed-road-is-closed" : "open-road-is-open", true, key, String);
      } else {
        const since = this.wrong.get(key) ?? now;
        this.wrong.set(key, since);
        const settled = now - Math.max(since, calm[host], services);
        this.check(
          expected ? "closed-road-is-closed" : "open-road-is-open",
          settled <= SETTLE_MS,
          `${key}@${since}`,
          () =>
            `${this.road(key)} is ${closed ? "closed" : "open"} in the router ${Math.round((now - since) / MIN)} minutes after it should be ${expected ? "closed" : "open"}`,
        );
        // A feed that fails for some minutes says nothing about the road.
        if (expected && before && !world.lies(host))
          this.check(
            "closure-survives-outage",
            now - services <= SETTLE_MS ||
              world.illFor(host) > 10 * MIN ||
              world.illFor(host) === 0,
            key,
            () =>
              `${this.road(key)} opened ${Math.round(world.illFor(host) / MIN)} minutes into an outage of its feed`,
          );
        if (closed && !world.lies(host))
          this.check(
            "nothing-stays-closed",
            now - Math.max(since, services) <= FORGET_MS,
            `${key}@${since}`,
            () =>
              `${this.road(key)} is still closed ${Math.round((now - since) / MIN)} minutes after its closure ended`,
          );
      }
      if (live !== undefined && live > 0) this.speed(key, live, now);
    }
    this.jams(now, speeds);
    this.archive();
  }

  /** A live speed must come from the road: what cars drove there or nearby in the last minutes. */
  private speed(key: string, live: number, now: number): void {
    const { truth } = this.world;
    const free = truth.edge(key).speedKph;
    if (live >= free * 0.8) return;
    if ((["ndw", "autobahn"] as const).some((h) => this.world.lies(h) || this.world.illFor(h)))
      return;
    const at = [0, 3, 6, 9, 12, 15, 20, 25].map((m) => now - m * MIN);
    const slow = this.world
      .near(key)
      .some((near) => at.some((t) => truth.speed(near, t) < truth.edge(near).speedKph * 0.9));
    this.check(
      "live-speed-is-true",
      slow || now - this.world.calmSince() < SETTLE_MS + 15 * MIN,
      `${key}@${Math.floor(now / (30 * MIN))}`,
      () => `${this.road(key)} has ${live} km/h in the router, cars drive ${free}`,
    );
  }

  private readonly freed = new Map<string, number>();
  /** A jam somebody measures is in the router. */
  private jams(now: number, speeds: (edge: { id: number }) => number | undefined): void {
    const { world } = this;
    const { truth, router, feeds } = world;
    const calm = Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
    if (now - calm < SETTLE_MS + 5 * MIN) return;
    const closed = truth.closed(now);
    // what a sensor has said all the while: a jam on a part of its road may not show
    const shown = [2, 5, 8, 11, 14].map((m) => feeds.slowed(now - m * MIN));
    for (const [key, ratio] of shown[0] as Map<string, number>) {
      if (closed.has(key) || !shown.every((at) => (at.get(key) ?? 1) < 0.4)) continue;
      const free = truth.edge(key).speedKph;
      const live = speeds(router?.graph.byKey.get(key) as { id: number });
      const right = live !== undefined && live < free * 0.75;
      // a round without a value frees the road until the next one: the feed's doing
      const gap = now - (feeds.gaps.get(key) ?? 0) < 4 * MIN;
      const since = right || gap ? now : (this.freed.get(key) ?? now);
      this.freed.set(key, since);
      this.check(
        "jam-is-in-the-router",
        // a sensor without a value for one round lets the jam go for that long
        now - since <= 5 * MIN,
        `${key}@${Math.floor(now / (60 * MIN))}`,
        () =>
          `${this.road(key)}: ${Math.round(ratio * free)} instead of ${free} km/h by its sensor, the router has ${live ?? "nothing"}`,
      );
    }
  }

  private archive(): void {
    const size = this.world.archiveSize();
    this.check("archive-keeps-its-size", size.now === size.built, "size", () =>
      JSON.stringify(size),
    );
  }

  road(key: string): string {
    const edge = this.world.truth.edge(key);
    return `${edge.way.names[0] ?? edge.way.roadClass} (${key}, ${edge.way.country})`;
  }

  // --- the traffic service's answers ----------------------------------------------------------

  /** One look at the API: all of it was asked within a second. */
  api(answers: Record<string, { status: number; body: unknown } | undefined>): void {
    const { world } = this;
    const { now } = world.kernel;
    // biome-ignore lint/suspicious/noExplicitAny: read as a stranger would
    const body = (name: string): any =>
      answers[name]?.status === 200 ? answers[name].body : undefined;
    for (const [name, answer] of Object.entries(answers))
      this.check(
        "api-answers",
        answer?.status === 200 || now - world.calmSince() < 2 * MIN,
        `${name}|${answer?.status}`,
        () => `${name} answers ${answer?.status ?? "nothing"}`,
      );
    const events = body("events")?.features as
      | Array<{ properties: Record<string, unknown> }>
      | undefined;
    if (events) {
      const ids = events.map((e) => e.properties.id);
      this.check(
        "ids-are-unique",
        new Set(ids).size === ids.length,
        "events",
        () => "two events have one id",
      );
      for (const { properties: p } of events) {
        const time = (name: string) => Date.parse(String(p[name]));
        this.check(
          "nothing-from-the-future",
          !(time("updatedAt") > now + MIN),
          `${p.id}`,
          () => `${p.id} was updated at ${p.updatedAt}`,
        );
        if (p.active) {
          this.check(
            "active-means-now",
            !(time("endsAt") < now - SETTLE_MS) || this.excused(now),
            `${p.id}|end`,
            () => `${p.id} is active and ended at ${p.endsAt}`,
          );
          this.check(
            "active-means-now",
            !(time("startsAt") > now + MIN),
            `${p.id}|start`,
            () => `${p.id} is active and starts at ${p.startsAt}`,
          );
        }
        this.check(
          "blocking-means-active",
          !p.blocking || !!p.active,
          `${p.id}`,
          () => `${p.id} blocks and isn't active`,
        );
      }
      // what the map shows as closed is what the router keeps cars off
      const calm = Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn"));
      if (now - calm > SETTLE_MS)
        for (const closure of world.truth.closures) {
          const own = events.filter((e) =>
            String(e.properties.id).includes(world.feeds.idOf(closure)),
          );
          const steady = world.steady(closure, now, SETTLE_MS);
          if (steady === undefined) continue;
          this.check(
            "map-shows-closure",
            own.some((e) => e.properties.blocking) === steady,
            `${closure.id}|${steady}`,
            () =>
              `closure ${closure.id} (${this.road(closure.edges[0] as string)}) is ${steady ? "" : "not "}in force, the API says ${JSON.stringify(own.map((e) => ({ active: e.properties.active, blocking: e.properties.blocking })))}`,
          );
        }
    }
    const shapes = body("shapes");
    const speeds = body("speeds");
    if (shapes && speeds && shapes.epoch === speeds.epoch) {
      const ids = shapes.features.map((f: { id: number }) => f.id);
      const known = new Set(ids);
      this.check(
        "ids-are-unique",
        known.size === ids.length,
        "shapes",
        () => "two shapes have one id",
      );
      const lost = speeds.speeds.filter(([id]: [number]) => !known.has(id));
      this.check(
        "speeds-have-shapes",
        !lost.length,
        "speeds",
        () => `${lost.length} speeds without a shape`,
      );
      for (const [source, at] of Object.entries(speeds.measuredAt as Record<string, string>)) {
        this.check(
          "nothing-from-the-future",
          !(Date.parse(at) > now + MIN),
          source,
          () => `${source} was measured at ${at}`,
        );
        // (a police report tells only when the jam began)
        if (source !== "autobahn")
          this.check(
            "speeds-are-fresh",
            Date.parse(at) > now - FORGET_MS,
            source,
            () => `${source} shows speeds of ${at}`,
          );
      }
    }
    const sources = body("sources")?.sources as
      | Array<{
          id: string;
          lastSuccessAt?: string;
          lastError?: string;
          pollIntervalS: number;
          matchedCount: number;
          itemCount: number;
        }>
      | undefined;
    for (const s of sources ?? []) {
      const host = s.id === "autobahn" ? "autobahn" : "ndw";
      const calm = Math.max(world.calmSince(), world.calmSince(host));
      if (now - calm < 2 * s.pollIntervalS * 1000 + 2 * MIN) continue;
      this.check(
        "feeds-are-read",
        Date.parse(s.lastSuccessAt ?? "") > now - 2 * s.pollIntervalS * 1000 - MIN,
        s.id,
        () => `${s.id} was last read at ${s.lastSuccessAt}: ${s.lastError}`,
      );
      this.check("no-error-without-reason", !s.lastError, s.id, () => `${s.id}: ${s.lastError}`);
    }
  }

  /** Some feed is or was just ill: what it says may be old. */
  private excused(now: number): boolean {
    const { world } = this;
    return (
      now - Math.max(world.calmSince(), world.calmSince("ndw"), world.calmSince("autobahn")) <
      SETTLE_MS
    );
  }

  // --- at the end of the day -------------------------------------------------------------------

  end(): void {
    const { world } = this;
    for (const [url, times] of world.asked) {
      // nobody asks a public feed more often than once a minute, restarts and new graphs apart
      const gaps = times.slice(1).map((t, i) => t - (times[i] as number));
      const hasty = gaps.filter((g) => g < 50_000).length;
      this.check(
        "feeds-are-spared",
        hasty <= 2 * world.upheavals + 1,
        url,
        () => `${url}: ${hasty} of ${times.length} requests came within 50 s of the one before`,
      );
    }
  }
}
