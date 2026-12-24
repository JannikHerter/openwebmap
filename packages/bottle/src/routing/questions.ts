import type { Random } from "../sim/random.ts";
import type { Town } from "../world/country.ts";
import {
  buildGraph,
  type Edge,
  metres,
  type Restriction,
  type Roads,
  type Spot,
  spotOf,
  type Way,
} from "../world/roads.ts";
import { project } from "../world/router.ts";
import { type RoutingCountry, routingCountry } from "./country.ts";
import {
  type Answered,
  type Draft,
  type Forbidden,
  placeAt,
  type RoutingQuestion,
  round,
  written,
  writtenChange,
} from "./format.ts";
import {
  type Change,
  contains,
  fastest,
  isThereAnother,
  type Ms,
  mapOf,
  type Place,
  type RoadMap,
  type Sequences,
  sameWay,
  sequencesOf,
  type Trip,
  type World,
} from "./truth.ts";

/** Of each kind, at most. */
const EACH = 4;
const TRIES = 600;
const [MIN, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
/** A second way within this of the best makes a question one of taste: only if there is no other. */
const margin = (seconds: number) => Math.max(10, 0.05 * seconds);
const isClose = (a: number, b: number) => Math.abs(a - b) <= margin(Math.min(a, b));
/** Metres from an end to any other road; on a motorway to the other carriageway. */
const CLEAR = 40;
const CLEAR_MOTORWAY = 10;

const CUT_OFF =
  "Truth: no route. Valhalla nearly always answers 200 all the same, with a route that begins or ends at the nearest road that leads on.";

export function routingQuestions(seed: number): { roads: Roads; questions: RoutingQuestion[] } {
  const country = routingCountry(seed);
  const { roads, random } = country;
  const map = mapOf(roads, buildGraph(roads, random.fork("graph"), 0).edges);
  const maker = new Maker(country, map);
  const answered = [...maker.turns(random.fork("turns")), ...maker.others(random.fork("others"))];
  const count = new Map<string, number>();
  const questions = answered.map((question) => {
    const n = (count.get(question.kind) ?? 0) + 1;
    count.set(question.kind, n);
    return written(`${seed}/${question.kind}/${n}`, question, map);
  });
  return { roads: { ...roads, restrictions: maker.restrictions }, questions };
}

class Maker {
  readonly restrictions: Restriction[] = [];
  private readonly country: RoutingCountry;
  private readonly map: RoadMap;
  /** The rules of the country: without closures, everything allowed that is. */
  private world: World;
  /** The same with an `only_*` over ways read strictly. */
  private strict: Sequences;
  private readonly deadEnds: Set<number>;

  constructor(country: RoutingCountry, map: RoadMap) {
    this.country = country;
    this.deadEnds = new Set(country.neighbourhoods.flatMap((n) => n.ways));
    this.map = map;
    this.strict = sequencesOf(map, []);
    this.world = { map, sequences: sequencesOf(map, []), changes: [], mayDrive: (e) => e.car };
  }

  /** With the truth and what it would be otherwise; undefined: the question isn't a clear one. */
  private answer(draft: Draft): Answered | undefined {
    const { from, to, leaves, changes = [], exclude = [], restriction, otherwise } = draft;
    const drives = (e: Edge) => !exclude.includes(e.way.toll ? "toll" : (e.way.use as "ferry"));
    const world = { ...this.world, changes, mayDrive: (e: Edge) => e.car && drives(e) };
    const truth = fastest(world, from, to, leaves);
    const others = this.restrictions.filter((r) => r !== restriction);
    const other = fastest(
      {
        ...world,
        ...(restriction && { sequences: sequencesOf(this.map, others) }),
        ...otherwise.world,
      },
      otherwise.from ?? from,
      otherwise.to ?? to,
      leaves,
    );
    if (!truth !== !!draft.reason || (!truth && !other)) return undefined;
    if (truth && other && (sameWay(truth, other) || isClose(truth.seconds, other.seconds)))
      return undefined;
    let close = false;
    if (truth) {
      const turnsRound = truth.legs.some((l, i) => truth.legs[i + 1]?.edge === l.edge.opposite);
      if (truth.waited || turnsRound) return undefined;
      // the same however an `only_*` over ways is read
      if (!sameWay(truth, fastest({ ...world, sequences: this.strict }, from, to, leaves)))
        return undefined;
      const limit = truth.seconds + margin(truth.seconds);
      close = isThereAnother(world, from, to, leaves, truth, limit);
    }
    const { reason, ...rest } = draft;
    const closures = changes.filter((c) => {
      const others = changes.filter((o) => o !== c);
      return reason && fastest({ ...world, changes: others }, from, to, leaves);
    });
    return {
      ...rest,
      close,
      ...(truth && { truth }),
      ...(other && { other }),
      ...(reason && {
        reason: {
          ...reason,
          ...(closures.length && { closures: closures.map(writtenChange) }),
        },
      }),
    };
  }

  // --- turn restrictions ---------------------------------------------------------------------

  /** Draws restrictions that somebody's fastest way breaks, and asks for that way. */
  turns(random: Random): Answered[] {
    const drafts: Answered[] = [];
    for (let round = 0; round < EACH; round++)
      for (const rule of ["no", "only"] as const)
        for (const [via, edges] of [
          ["node", 2],
          ["way", 3],
          ["ways", 4],
        ] as const)
          for (const position of ["first", "middle", "last"] as const) {
            const kind = `turn/${rule}/via-${via}/${position}`;
            const taken = drafts.flatMap((d) => [d.truth, d.other]).map(edgesOf);
            const draft = this.draw(() => this.turn(random, kind, rule, edges, position, taken));
            if (draft) drafts.push(draft);
          }
    return drafts;
  }

  private turn(
    random: Random,
    kind: string,
    rule: "no" | "only",
    n: number,
    position: "first" | "middle" | "last",
    /** Ways of earlier questions: a restriction that isn't broken by them doesn't change them. */
    taken: Edge[][],
  ): Answered | undefined {
    const trip = this.randomTrip(random);
    const edges = trip?.best.legs.map((l) => l.edge) ?? [];
    const last = edges.length - n;
    if (!trip || last < 2) return undefined;
    const at = position === "first" ? 0 : position === "last" ? last : random.int(1, last - 1);
    const run = edges.slice(at, at + n);
    const [from, to] = [run[0] as Edge, run.at(-1) as Edge];
    const via = run.slice(1, -1);
    const onward = (this.map.out.get(to.from) ?? []).filter(
      (e) => e.car && e !== run.at(-2)?.opposite && e !== to,
    );
    const target = rule === "no" ? to : onward.length ? random.pick(onward) : undefined;
    if (!target || !onward.length) return undefined;
    // as OSM asks: its ways begin and end at the junctions, and none is there twice
    const atEnd = (node: number, { nodes }: Way) => nodes[0] === node || nodes.at(-1) === node;
    const single = via.every((e) => this.map.edges.filter((o) => o.way === e.way).length === 2);
    const ways = [from, ...via, target].map((e) => e.way);
    if (!single || !atEnd(from.to, from.way) || !atEnd(target.from, target.way)) return undefined;
    if (new Set([...ways, to.way]).size < new Set([...run, target]).size) return undefined;
    if (ways.some((w) => w.use === "ferry" || w.private || w.destination)) return undefined;
    if (this.restrictions.some((r) => r.from === from.way.id && r.to === target.way.id))
      return undefined;
    const turn = turnOf(from, target);
    // (Valhalla's import doesn't know `only_u_turn`: it wouldn't be in its tiles)
    if (rule === "only" && turn === "u_turn") return undefined;
    const viaNode = { node: from.to };
    const viaWays = { ways: via.map((e) => e.way.id) };
    const restriction: Restriction = {
      id: 101 + this.restrictions.length,
      rule: `${rule}_${turn}`,
      from: from.way.id,
      via: via.length ? viaWays : viaNode,
      to: target.way.id,
    };
    const { byFirst } = sequencesOf(this.map, [restriction], true);
    const sequences = [...byFirst.values()].flat();
    if (taken.some((path) => sequences.some((s) => contains(path, s)))) return undefined;
    this.restrict([...this.restrictions, restriction]);
    const over = via.length ? viaWays : { node: from.to + 1 };
    const not = rule === "no" ? [to] : [...onward, to].filter((e) => e !== target);
    const draft: Draft = {
      ...trip,
      kind,
      restriction,
      forbidden: not.map((e) => ({ from: from.way.id, via: over, to: e.way.id })),
      otherwise: { if: `restriction ${restriction.id} (${restriction.rule}) didn't exist` },
    };
    const answered = this.answer(draft);
    if (answered && !answered.close) return answered;
    this.restrict(this.restrictions.slice(0, -1));
    return undefined;
  }

  private restrict(all: Restriction[]) {
    this.restrictions.splice(0, this.restrictions.length, ...all);
    this.world = { ...this.world, sequences: sequencesOf(this.map, all) };
    this.strict = sequencesOf(this.map, all, true);
  }

  // --- everything else -----------------------------------------------------------------------

  others(random: Random): Answered[] {
    const kinds: Record<string, (r: Random) => Draft | undefined> = {
      ...this.access(),
      ...this.closures(),
      ...this.cutOff(),
      ...this.jams(),
      ...this.ferryAndToll(),
      ...this.behindTheStart(),
    };
    return Object.entries(kinds).flatMap(([kind, make]) => {
      const stream = random.fork(kind);
      return Array.from({ length: EACH }, () =>
        this.draw(() => {
          const draft = make(stream);
          return draft && this.answer({ ...draft, kind });
        }),
      ).filter((d) => d !== undefined);
    });
  }

  private draw(make: () => Answered | undefined): Answered | undefined {
    for (let i = 0; i < TRIES; i++) {
      const draft = make();
      if (draft && (!draft.close || i > TRIES / 2)) return draft;
    }
    return undefined;
  }

  private access() {
    const isPrivate = (e: Edge) => !!e.way.private;
    const forResidents = (e: Edge) => !!e.way.destination;
    const deadEnd = (e: Edge) => this.deadEnds.has(e.way.id);
    const through = (which: (way: Way) => boolean) => (random: Random) => {
      const near = this.around(random, which);
      const trip = this.randomTrip(random, { openAccess: true }, near);
      const short = trip?.best.legs
        .map((l) => l.edge)
        .filter((e) => e.way.private || e.way.destination);
      if (!short?.length || !short.every((e) => which(e.way))) return undefined;
      return {
        ...trip,
        kind: "",
        forbidden: waysOf(short).flatMap(bothWays),
        otherwise: { if: "everybody could drive through", world: { openAccess: true } },
      } as Draft;
    };
    /** A trip that has to begin or end there, though nobody may drive through. */
    const reach = (end: "from" | "to", which: (e: Edge) => boolean) => (random: Random) => {
      const trip = this.randomTrip(random, {}, { [end]: which });
      const mayDrive = (e: Edge) => e.car && !which(e);
      const name = which === deadEnd ? "dead ends" : "such roads";
      return (
        trip && {
          ...trip,
          kind: "",
          otherwise: { if: `${name} were never used`, world: { mayDrive } },
        }
      );
    };
    const oneWay = (random: Random) => {
      const street = (e: Edge) => e.car || (e.way.oneWay && e.way.roadClass === "residential");
      const trip = this.randomTrip(random, { mayDrive: street });
      const against = trip?.best.legs.map((l) => l.edge).find((e) => !e.car);
      if (!trip || !against) return undefined;
      const { way } = against;
      return {
        ...trip,
        kind: "",
        forbidden: [{ way: way.id, direction: "backward" }],
        otherwise: {
          if: `way ${way.id} weren't a one-way street`,
          world: { mayDrive: (e: Edge) => e.car || e.way === way },
        },
      } as Draft;
    };
    return {
      "access/one-way": oneWay,
      "access/through-destination": through((way) => !!way.destination),
      "access/through-private": through((way) => !!way.private),
      "access/from-destination": reach("from", forResidents),
      "access/to-destination": reach("to", forResidents),
      "access/from-private": reach("from", isPrivate),
      "access/to-private": reach("to", isPrivate),
      "access/from-dead-end": reach("from", deadEnd),
      "access/to-dead-end": reach("to", deadEnd),
    };
  }

  private closures() {
    type Trips = Draft & { best: Trip };
    const none = { if: "the road weren't closed", world: { changes: [] } };
    const forGood = (changes: Change[]) => ({
      if: "the closure had no beginning and no end",
      world: { changes: changes.map((c) => ({ ...c, since: 0, until: c.until + 10 * DAY })) },
    });
    const with_ = (
      trip: Trips,
      changes: Change[],
      otherwise: Draft["otherwise"] = none,
    ): Draft => ({
      ...trip,
      changes,
      forbidden: changes.map(writtenChange),
      otherwise,
    });
    /** Closed before it leaves, until long after it has arrived. */
    const long = (trip: Trips): [Ms, Ms] => [trip.leaves - 3 * HOUR, trip.leaves + 9 * HOUR];
    const close = (e: Edge, a: number, b: number, [since, until]: [Ms, Ms]) =>
      this.change(e, a, b, since, until, 0);
    /** A closure in the middle of a trip's way: `late` = it takes four minutes to get there. */
    const onTheWay =
      (
        make: (trip: Trips, edge: Edge, arrives: Ms, leavesIt: Ms) => Draft | undefined,
        late = false,
      ) =>
      (random: Random) => {
        const trip = this.randomTrip(random);
        const legs = trip?.best.legs
          .slice(1, -1)
          .filter((l) => l.edge.way.use !== "ferry" && (!late || l.starts > trip.leaves + 4 * MIN));
        if (!trip || !legs?.length) return undefined;
        const leg = random.pick(legs);
        return make(trip as Trips, leg.edge, leg.starts, leg.ends);
      };
    /** A closure on the very road a trip begins or ends on; `along`: where on it that is. */
    const atEnd =
      (end: "from" | "to", part: (along: number) => [number, number], otherwise?: "whole") =>
      (random: Random) => {
        const trip = this.randomTrip(random);
        const leg = trip?.best.legs.at(end === "from" ? 0 : -1);
        if (!trip || !leg) return undefined;
        const [a, b] = part(end === "from" ? leg.from : leg.to);
        const whole = { changes: [close(leg.edge, 0, 1, long(trip as Trips))] };
        return with_(
          trip as Trips,
          [close(leg.edge, a, b, long(trip as Trips))],
          otherwise && { if: "the whole road were closed in this direction", world: whole },
        );
      };
    const between = (a: number, b: number): [number, number] => [
      a + (b - a) * 0.3,
      a + (b - a) * 0.7,
    ];
    const halfway = (trip: Trips, arrives: Ms) => trip.leaves + (arrives - trip.leaves) / 2;
    return {
      "closure/on-the-way": onTheWay((trip, edge) =>
        with_(trip, [close(edge, 0.3, 0.7, long(trip))]),
      ),
      "closure/both-directions": onTheWay((trip, edge) => {
        const both = [edge, edge.opposite].map((e) => close(e, 0.3, 0.7, long(trip)));
        return edge.opposite.car ? with_(trip, both) : undefined;
      }),
      "closure/other-direction": onTheWay((trip, edge) => {
        if (!edge.opposite.car) return undefined;
        const there = close(edge, 0.3, 0.7, long(trip));
        const back = close(edge.opposite, 0.3, 0.7, long(trip));
        const world = { changes: [there, back] };
        return with_(trip, [back], { if: "both directions were closed", world });
      }),
      "closure/ahead-on-the-first-road": atEnd("from", (at) => between(at, 1)),
      "closure/before-the-end-on-the-last-road": atEnd("to", (at) => between(0, at)),
      "closure/behind-the-start": atEnd("from", (at) => between(0, at), "whole"),
      "closure/beyond-the-end": atEnd("to", (at) => between(at, 1), "whole"),
      "closure/start-inside": atEnd("from", (at) => [at / 2, (at + 1) / 2]),
      "closure/end-inside": atEnd("to", (at) => [at / 2, (at + 1) / 2]),
      "closure/begins-before-the-car-is-there": onTheWay(
        (trip, edge, arrives) =>
          with_(trip, [close(edge, 0.3, 0.7, [halfway(trip, arrives), trip.leaves + 9 * HOUR])]),
        true,
      ),
      "closure/ends-before-the-car-is-there": onTheWay((trip, edge, arrives) => {
        const changes = [close(edge, 0.3, 0.7, [trip.leaves - 3 * HOUR, halfway(trip, arrives)])];
        return with_(trip, changes, forGood(changes));
      }, true),
      "closure/begins-after-the-car-has-passed": onTheWay((trip, edge, _, passed) => {
        const since = trip.leaves + (passed - trip.leaves) * 1.5 + 2 * MIN;
        const changes = [close(edge, 0.3, 0.7, [since, trip.leaves + 9 * HOUR])];
        return with_(trip, changes, forGood(changes));
      }),
      "closure/over-when-the-car-leaves": onTheWay((trip, edge) => {
        const changes = [close(edge, 0.3, 0.7, [trip.leaves - 5 * HOUR, trip.leaves - HOUR])];
        return with_({ ...trip, now: trip.leaves - 3 * HOUR }, changes, forGood(changes));
      }),
      "closure/not-yet-but-when-the-car-leaves": onTheWay((trip, edge) =>
        with_({ ...trip, now: trip.leaves - 3 * HOUR }, [
          close(edge, 0.3, 0.7, [trip.leaves - HOUR, trip.leaves + 9 * HOUR]),
        ]),
      ),
    };
  }

  private cutOff() {
    const { neighbourhoods, island } = this.country;
    /** Every road that leaves a neighbourhood or a street is closed, both ways. */
    const closed = (end: "from" | "to") => (random: Random) => {
      const street = random.chance(0.5);
      const { gate, ways } = random.pick(neighbourhoods);
      const inside = (e: Edge) => e.way.id !== gate && ways.includes(e.way.id);
      const trip = this.randomTrip(random, {}, street ? {} : { [end]: inside });
      if (!trip) return undefined;
      const { edge, along } = trip[end];
      const only = this.map.edges.find((e) => e.forward && e.way.id === gate) as Edge;
      const parts: Array<[Edge, number, number]> = street
        ? [
            [edge, along * 0.3, along * 0.7],
            [edge, along + (1 - along) * 0.3, along + (1 - along) * 0.7],
          ]
        : [[only, 0.3, 0.7]];
      const [since, until] = [trip.leaves - 3 * HOUR, trip.leaves + 9 * DAY];
      const changes = parts.flatMap(([e, a, b]) => [
        this.change(e, a, b, since, until, 0),
        ...(e.opposite.car ? [this.change(e.opposite, 1 - b, 1 - a, since, until, 0)] : []),
      ]);
      return {
        ...trip,
        kind: "",
        changes,
        forbidden: changes.map(writtenChange),
        reason: { end, why: "closed" as const },
        otherwise: { if: "the road weren't closed", world: { changes: [] } },
        note: CUT_OFF,
      };
    };
    const ashore = (end: "from" | "to") => (random: Random) => {
      const trip = this.randomTrip(random);
      if (!trip) return undefined;
      const place = this.place(random, (e) => e.way.id === island);
      if (!place) return undefined;
      const mainland = this.nearest(spotAt(place));
      return {
        ...trip,
        kind: "",
        [end]: place,
        reason: { end, why: "an island" as const },
        otherwise: { if: "it began or ended at the nearest road of the mainland", [end]: mainland },
        note: CUT_OFF,
      };
    };
    return {
      "cut-off/start": closed("from"),
      "cut-off/end": closed("to"),
      "cut-off/from-the-island": ashore("from"),
      "cut-off/to-the-island": ashore("to"),
    };
  }

  private jams() {
    /** One to four pieces of its way at a tenth of the speed. `when`: since and until, from its times. */
    const jam =
      (when: (leaves: Ms, arrives: Ms) => [Ms, Ms], over = false) =>
      (random: Random): Draft | undefined => {
        const trip = this.randomTrip(random);
        const legs = trip?.best.legs.slice(1, -1).filter((l) => l.edge.way.use !== "ferry") ?? [];
        if (!trip || !legs.length) return undefined;
        const first = random.int(0, legs.length - 1);
        const slow = legs.slice(first, first + random.int(1, 4));
        const starts = (slow[0] as (typeof slow)[number]).starts;
        if (starts < trip.leaves + 4 * MIN) return undefined;
        const [since, until] = when(trip.leaves, starts);
        const changes = slow.map(({ edge }) => {
          const kph = Math.round((this.map.kph.get(edge.way) as number) / 10);
          return this.change(edge, 0, 1, since, until, kph);
        });
        const always = changes.map((c) => ({ ...c, since: 0, until: c.until + DAY }));
        return {
          ...trip,
          now: over ? since + HOUR : trip.now,
          changes,
          otherwise: over
            ? { if: "the jam were still there", world: { changes: always } }
            : { if: "there were no jam", world: { changes: [] } },
        };
      };
    return {
      "jam/now": jam((leaves) => [leaves - HOUR, leaves + 4 * HOUR]),
      "jam/builds-up-ahead": jam((leaves, starts) => [(leaves + starts) / 2, leaves + 4 * HOUR]),
      "jam/over-when-the-car-leaves": jam((leaves) => [leaves - 4 * HOUR, leaves - HOUR], true),
    };
  }

  private ferryAndToll() {
    const uses = { ferry: (w: Way) => w.use === "ferry", toll: (w: Way) => !!w.toll };
    const drive = (what: "ferry" | "toll", excluded: boolean) => (random: Random) => {
      const trip = this.randomTrip(random, {}, this.around(random, uses[what]));
      const ways = this.map.roads.ways.filter(uses[what]);
      if (!trip?.best.legs.some((l) => uses[what](l.edge.way))) return undefined;
      const mayDrive = (e: Edge) => e.car && (excluded || !uses[what](e.way));
      return {
        ...trip,
        ...(excluded && { exclude: [what], forbidden: ways.flatMap(bothWays) }),
        otherwise: {
          if: excluded ? `a ${what} were fine` : `the ${what} were left out`,
          world: { mayDrive },
        },
      };
    };
    return {
      "ferry/fastest": drive("ferry", false),
      "ferry/excluded": drive("ferry", true),
      "toll/fastest": drive("toll", false),
      "toll/excluded": drive("toll", true),
    };
  }

  /** The destination lies behind the start on a road of one direction: once round, or no route. */
  private behindTheStart() {
    const behind =
      (which: (way: Way) => boolean, clear: number, wayRound = true) =>
      (random: Random): Draft | undefined => {
        const from = this.place(random, (e) => e.way.oneWay && which(e.way), clear);
        if (!from) return undefined;
        const { edge, along } = from;
        const back = random.between(5, Math.min(300, along * edge.lengthM));
        const to = { edge, along: along - back / edge.lengthM };
        if (!this.isClear(to, clear)) return undefined;
        const { now } = this.someTime(random);
        // does nothing lead there, or nothing away from the start?
        const town = this.nearest((this.country.towns[0] as Town).at);
        const end = fastest(this.world, town, to, now) ? "from" : "to";
        return {
          kind: "",
          ...{ from, to, now, leaves: now },
          forbidden: [{ way: edge.way.id, direction: "backward" }],
          ...(!wayRound && {
            reason: { end, why: "a one-way road without an exit" },
            note: CUT_OFF,
          }),
          otherwise: {
            if: `way ${edge.way.id} weren't one-way`,
            world: { mayDrive: (e) => e.car || e.way === edge.way },
          },
        };
      };
    const motorway = (w: Way) => w.roadClass === "motorway";
    return {
      "behind-the-start/one-way-street": behind((w) => !motorway(w), CLEAR),
      "behind-the-start/motorway": behind(motorway, CLEAR_MOTORWAY),
      "behind-the-start/motorway-without-an-exit": behind(motorway, CLEAR_MOTORWAY, false),
    };
  }

  // --- places --------------------------------------------------------------------------------

  /** Two places and the best way between them; half of the trips stay in one part of the country. */
  private randomTrip(
    random: Random,
    world: Partial<World> = {},
    which: { from?: (e: Edge) => boolean; to?: (e: Edge) => boolean } = {},
  ): (Draft & { best: Trip }) | undefined {
    const from = this.place(random, which.from ?? this.isUsual);
    if (!from) return undefined;
    const [center, near] = [spotAt(from), random.chance(0.5) ? 1500 : 60_000];
    const to = this.place(
      random,
      which.to ?? ((e) => this.isUsual(e) && metres(e.shape[0] as Spot, center) < near),
    );
    const { now } = this.someTime(random);
    if (!to || from.edge.way === to.edge.way) return undefined;
    const best = fastest({ ...this.world, ...world }, from, to, now);
    if (!best || best.legs.length < 3) return undefined;
    return { kind: "", from, to, now, leaves: now, otherwise: { if: "" }, best };
  }

  /** Some morning or afternoon in March, on a whole minute. */
  private someTime(random: Random) {
    return { now: Date.UTC(2027, 2, random.int(1, 26), random.int(6, 17), random.int(0, 59)) };
  }

  private readonly isUsual = ({ way }: Edge) =>
    !way.private &&
    !way.destination &&
    !way.toll &&
    way.roadClass !== "motorway" &&
    way.id !== this.country.island &&
    !this.deadEnds.has(way.id);

  /** Both ends within 4 km of one of the ways like this: many such trips lead over it. */
  private around(random: Random, which: (way: Way) => boolean) {
    const { nodes, ways } = this.map.roads;
    const way = random.pick(ways.filter(which));
    const near = (e: Edge) =>
      this.isUsual(e) && way.nodes.some((n) => metres(nodes[n] as Spot, e.shape[0] as Spot) < 4000);
    return { from: near, to: near };
  }

  /** Somewhere on a road like this, clearly on one road only. */
  private place(random: Random, which: (e: Edge) => boolean, clear = CLEAR): Place | undefined {
    const candidates = this.map.edges.filter(
      (e) =>
        e.forward && e.lengthM > 2 * clear && e.way.use === "road" && !e.way.bridge && which(e),
    );
    for (let i = 0; i < 20 && candidates.length; i++) {
      const place = { edge: random.pick(candidates), along: random.between(0.25, 0.75) };
      if (this.isClear(place, clear)) return place;
    }
    return undefined;
  }

  private isClear(place: Place, clear: number): boolean {
    const spot = spotAt(place);
    const others = this.map.edges.filter((e) => e.forward && e !== place.edge);
    return others.every((e) => project(e.shape, spot).distanceM >= clear);
  }

  /** The nearest place on a road that leads to the towns. */
  private nearest(spot: Spot): Place {
    const { island } = this.country;
    const roads = this.map.edges.filter((e) => e.forward && e.way.id !== island);
    return roads
      .map((edge) => ({ edge, ...project(edge.shape, spot) }))
      .reduce((a, b) => (b.distanceM < a.distanceM ? b : a));
  }

  private change(e: Edge, a: number, b: number, since: Ms, until: Ms, kph: number): Change {
    const [begins, ends] = this.map.shares.get(e) as [number, number];
    const share = (x: number) => round(begins + (ends - begins) * x, 4);
    return {
      way: e.way.id,
      direction: e.forward ? "forward" : "backward",
      from: Math.min(share(a), share(b)),
      to: Math.max(share(a), share(b)),
      since: Math.round(since / 1000) * 1000,
      until: Math.round(until / 1000) * 1000,
      kph,
    };
  }
}

const bothWays = (way: Way): Forbidden[] => [
  { way: way.id, direction: "forward" },
  ...(way.oneWay ? [] : [{ way: way.id, direction: "backward" as const }]),
];
const edgesOf = (trip?: Trip) => trip?.legs.map((l) => l.edge) ?? [];
const waysOf = (edges: Edge[]) => [...new Set(edges.map((e) => e.way))];
const spotAt = (place: Place): Spot => spotOf(placeAt(place));

/** A turn's name in OSM, by the angle between the end of one road and the start of another. */
function turnOf(from: Edge, to: Edge): "left_turn" | "right_turn" | "straight_on" | "u_turn" {
  const heading = (a: Spot, b: Spot) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
  const before = heading(from.shape.at(-2) as Spot, from.shape.at(-1) as Spot);
  const after = heading(to.shape[0] as Spot, to.shape[1] as Spot);
  const turn = ((after - before + 540) % 360) - 180;
  if (Math.abs(turn) < 30) return "straight_on";
  if (Math.abs(turn) > 150) return "u_turn";
  return turn < 0 ? "left_turn" : "right_turn";
}
