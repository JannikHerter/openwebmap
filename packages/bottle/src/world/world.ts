import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Files } from "../sim/files.ts";
import { Kernel, type Owner } from "../sim/kernel.ts";
import {
  type Fault,
  Network,
  NetworkError,
  type WireRequest,
  type WireResponse,
} from "../sim/network.ts";
import { responseOf, SimProcess, type Surroundings } from "../sim/process.ts";
import { Random } from "../sim/random.ts";
import { type Country, makeCountry } from "./country.ts";
import { Feeds } from "./feeds.ts";
import { Driver, Planner, Watcher } from "./people.ts";
import { type Closure, type Host, makePlan, type Plan } from "./plan.ts";
import { buildGraph, type Graph } from "./roads.ts";
import { closeRouters, json, Router } from "./router.ts";
import { Rules, type Violation } from "./rules.ts";
import { Truth } from "./truth.ts";

const MIN = 60_000;
export const SITE = "openwebmap.org";
/** More requests of one page in a minute than any use of it needs. */
const STORM = 60;
/** The feeds' longest interval, and a little. */
const ASKED_EVERY_MS = 6 * MIN;
const TAR = "/bottle/valhalla/traffic.tar";
const TILES = "/bottle/valhalla/valhalla_tiles.tar";

/** A `Check` of apps/truth, as far as the bottle needs to know it. */
export type Judged = { id: string; features: Record<string, string | number> } & Record<
  string,
  unknown
>;

export interface DayOptions {
  patch?: Surroundings["patch"];
  /** Keep every event as text. */
  trace?: boolean;
  print?: (line: string) => void;
  /** Take another plan than the seed's (shrinking). */
  plan?: Plan;
}

export interface DayResult {
  plan: Plan;
  violations: Violation[];
  fingerprint: string;
  events: number;
  ms: number;
  checks: Record<string, number>;
  judged: Judged[];
  trace?: string[];
}

/** The plan a seed stands for. */
export function planOf(seed: number): Plan {
  const { random } = new Kernel({ seed, start: 0 });
  const country = makeCountry(random.fork("country"));
  const graph = buildGraph(country.roads, random.fork("graph"), 1);
  return makePlan(seed, random.fork("plan"), country, graph);
}

/** Lives through one day and tells which rules didn't hold. */
export async function day(seed: number, options: DayOptions = {}): Promise<DayResult> {
  const began = performance.now();
  const plan = options.plan ?? planOf(seed);
  const world = new World(plan, options);
  try {
    await world.live();
  } finally {
    world.close();
  }
  return {
    plan,
    violations: world.rules.violations,
    fingerprint: world.kernel.fingerprint(),
    events: world.kernel.events,
    ms: performance.now() - began,
    checks: Object.fromEntries(world.rules.checks),
    judged: world.judged,
    ...(world.kernel.trace && { trace: world.kernel.trace }),
  };
}

/** One small country with our services in it. */
export class World {
  readonly plan: Plan;
  readonly kernel: Kernel;
  readonly network: Network;
  readonly files: Files;
  readonly country: Country;
  readonly truth: Truth;
  readonly feeds: Feeds;
  readonly rules: Rules;
  readonly around: Surroundings;
  /** The routing engine that runs, if one does. */
  router: Router | undefined;
  graph: Graph;
  traffic: SimProcess | undefined;
  /** When each address of a feed was asked. */
  readonly asked = new Map<string, number[]>();
  /** Questions with answers and truth, in the format of apps/truth (`Check`). */
  readonly judged: Judged[] = [];
  /** Restarts and new graphs so far. */
  upheavals = 0;
  private readonly minutes = new Map<string, { minute: number; paths: string[] }>();
  /** The end of the last trouble by what it touches; "" = the services themselves. */
  private readonly calm = new Map<Host | "", number>();
  private readonly dir: string;
  private builds = 0;
  private routerOwner: Owner & { alive: boolean } = { ...this.owner("valhalla"), alive: false };
  private readonly people: Owner = this.owner("world");
  private readonly frozen = new Map<string, WireResponse>();
  private flaky = 0;

  constructor(plan: Plan, options: DayOptions) {
    this.plan = plan;
    this.kernel = new Kernel({ seed: plan.seed, start: plan.start, trace: options.trace ?? false });
    const { kernel } = this;
    const { random } = kernel;
    this.dir = mkdtempSync(join(tmpdir(), "bottle-"));
    this.files = new Files(kernel, this.dir);
    this.network = new Network(kernel);
    this.country = makeCountry(random.fork("country"));
    this.graph = this.build();
    this.truth = new Truth(plan, this.graph);
    this.feeds = new Feeds(this.truth, this.graph, random.fork("feeds"));
    this.rules = new Rules(this);
    const print = options.print ?? (() => {});
    this.around = {
      kernel,
      network: this.network,
      files: this.files,
      log: (process, line) => {
        print(`${new Date(kernel.now).toISOString()} [${process}] ${line}`);
      },
      ended: (process, code, error) => {
        this.rules.check(
          "no-service-dies",
          process.expected === true,
          `${process.name}|${String((error as Error)?.message ?? code)}`,
          () =>
            `${process.name} ended by itself with ${code}: ${(error as Error)?.stack ?? "no error"}`,
        );
        // Docker starts it again
        if (process === this.traffic && !process.expected) {
          this.upset("");
          this.after(10_000, "restart", () => this.startTraffic());
        }
      },
      threadDelay: (r) => r.latency(2, 1.2),
      ...(options.patch && { patch: options.patch }),
    };
    this.network.fault = (request, host) => this.fault(request, host);
    this.network.seen = (request, answer) => this.seen(request, answer);
    this.network.distance.set("traffic", 1);
  }

  private owner(name: string): Owner {
    return {
      name,
      alive: true,
      failed(error) {
        throw error;
      },
    };
  }

  /** Something the world does later. */
  after(ms: number, label: string, run: () => void | Promise<void>): void {
    this.at(this.kernel.now + ms, label, run);
  }
  at(time: number, label: string, run: () => void | Promise<void>): void {
    this.kernel.at(time, this.people, label, () => {
      // awaited before the next event, so that it may let things happen itself
      this.kernel.between.push(async () => {
        await run();
      });
    });
  }

  // --- the day -------------------------------------------------------------------------------

  async live(): Promise<void> {
    const { kernel, plan, network } = this;
    SimProcess.resetPids();
    const end = plan.start + plan.hours * 60 * MIN;
    network.listen(SITE, this.people, (request) => this.gateway(request));
    network.listen("verkehr.autobahn.de", this.people, (request) =>
      this.ill(request, "autobahn", () => this.feeds.autobahn(request, kernel.now)),
    );
    network.listen("opendata.ndw.nu", this.people, (request) =>
      this.ill(request, "ndw", () => this.feeds.ndw(request, kernel.now)),
    );
    this.upset("");
    this.install(this.graph);
    this.startRouter();
    this.after(1000, "the traffic service starts", () => this.startTraffic());

    for (const item of plan.items) {
      if (item.kind === "restart")
        this.at(item.at, item.how, () => this.restart(item.how, item.downS));
      if (item.kind === "swap") this.at(item.at, "a new graph", () => this.swap(item));
      if (item.kind === "ill") {
        this.at(item.from, `${item.host} ${item.how}`, () => this.upset(this.touches(item.host)));
        this.at(item.to, `${item.host} is well`, () => this.upset(this.touches(item.host)));
      }
      const person =
        item.kind === "trip"
          ? new Driver(this, item)
          : item.kind === "planned"
            ? new Planner(this, item)
            : item.kind === "watch"
              ? new Watcher(this, item)
              : undefined;
      if (person)
        this.at((item as { at: number }).at, `${person.name} begins`, () => person.begin());
    }
    const minute = () => {
      if (kernel.now >= end) return;
      this.rules.everyMinute();
      this.after(MIN, "a minute", minute);
    };
    this.after(MIN, "a minute", minute);
    const look = () => {
      this.look();
      if (kernel.now + 7 * MIN < end) this.after(7 * MIN, "a look", look);
    };
    this.after(3 * MIN, "a look", look);
    await kernel.run(end);
    this.rules.end();
  }

  close(): void {
    this.traffic?.kill();
    closeRouters();
    rmSync(this.dir, { recursive: true, force: true });
  }

  // --- troubles --------------------------------------------------------------------------------

  private touches(host: Host): Host | "" {
    return host === "autobahn" || host === "ndw" ? host : "";
  }

  /** Something went wrong (or right again) now. */
  upset(what: Host | ""): void {
    this.calm.set(what, this.kernel.now);
  }

  /** Since when a feed (or, without a name, the services) has had no trouble. */
  calmSince(host: Host | "" = ""): number {
    if (this.illFor(host)) return this.kernel.now;
    // on their way back
    const down = !this.routerOwner.alive || this.traffic?.alive === false;
    if (!host && down) return this.kernel.now;
    return this.calm.get(host) ?? this.plan.start;
  }

  private illness(host: Host) {
    const { now } = this.kernel;
    return this.plan.items.find(
      (i) => i.kind === "ill" && i.host === host && i.from <= now && now < i.to,
    ) as { how: string; from: number } | undefined;
  }

  /**
   * How long a feed has been failing (ms), 0 = it is well. Illnesses count as one that overlap, or
   * follow each other sooner than the feed is asked again.
   */
  illFor(host: Host | ""): number {
    const { now } = this.kernel;
    const all: readonly Host[] = host ? [host] : ["router", "gateway"];
    const since = (h: Host): number => {
      let from = this.illness(h)?.from;
      if (from === undefined) return 0;
      const own = this.plan.items.flatMap((i) => (i.kind === "ill" && i.host === h ? [i] : []));
      // from the latest to the earliest, as long as they hang together
      for (const i of own.sort((a, b) => b.to - a.to))
        if (i.from < from && i.to > from - ASKED_EVERY_MS) from = i.from;
      return now - from + 1;
    };
    return Math.max(...all.map(since));
  }

  /** The feed answers, but not with what is so, and nobody could tell. */
  lies(host: Host): boolean {
    const { now } = this.kernel;
    return this.plan.items.some(
      (i) =>
        i.kind === "ill" &&
        i.host === host &&
        (i.how === "empty" || i.how === "frozen") &&
        i.from <= now &&
        now < i.to + 15 * MIN,
    );
  }

  private fault(request: WireRequest, host: string): Fault | undefined {
    const name = (
      {
        "verkehr.autobahn.de": "autobahn",
        "opendata.ndw.nu": "ndw",
        "valhalla:8002": "router",
        [SITE]: "gateway",
      } as Record<string, Host>
    )[host];
    if (name === "autobahn" || name === "ndw") {
      const url = request.url;
      this.asked.set(url, [...(this.asked.get(url) ?? []), this.kernel.now]);
    }
    const how = name && this.illness(name)?.how;
    if (how === "refused" || how === "silent") return { kind: how };
    if (how === "slow") return { kind: "slow", ms: 8000 };
    if (how === "partly" && this.hit(request.url, name as Host)) return { kind: "reset" };
    if (how === "flaky" && this.flaky++ % 3 === 0) return { kind: "reset" };
    if (how === "down" && (name === "router" || name === "gateway"))
      return { kind: "answer", response: page(503) };
    return undefined;
  }

  /** Whether an address is one of those that fail all through a `partly`. */
  private hit(url: string, host: Host): boolean {
    const from = this.illness(host)?.from;
    // (the list of the roads answers, or it would be `down`)
    return !url.endsWith("/") && new Random(`${this.plan.seed} ${from} ${url}`).chance(0.4);
  }

  /** A feed's answer when the feed isn't well. */
  private ill(request: WireRequest, host: Host, answer: () => WireResponse): WireResponse {
    const how = this.illness(host)?.how;
    if (how === "down") return page(503);
    if (how === "html") return page(200);
    const now = answer();
    if (how === "cut") return { ...now, cutAt: Math.floor(now.body.length / 2) };
    if (how === "empty") return this.feeds.empty(request, now);
    if (how === "frozen") {
      // (each illness has its own: another one may begin as this one ends)
      const key = `${this.illness(host)?.from} ${request.url}`;
      const kept = this.frozen.get(key) ?? now;
      this.frozen.set(key, kept);
      return kept;
    }
    return now;
  }

  // --- the router and its graph ----------------------------------------------------------------

  private build(): Graph {
    const random = this.kernel.random.fork(`graph ${++this.builds}`);
    return buildGraph(this.country.roads, random, Math.floor(this.kernel.now / 1000) - 3600);
  }

  private install(graph: Graph): void {
    // (the router names its graph by this date, and the traffic service compares the two)
    this.files.replace(TILES, graph.tilesTar, graph.builtAt * 1000);
    this.files.replace(TAR, graph.trafficTar);
  }

  /** Puts lines on the roads for the people in the world, whether the router runs or not. */
  matcher(): Router {
    if (this.places?.graph !== this.graph) this.places = this.newRouter();
    return this.places;
  }
  private places: Router | undefined;
  private newRouter = () => new Router(this.graph, this.files, TAR, () => this.kernel.now);

  private startRouter(): void {
    this.routerOwner = { ...this.owner("valhalla"), alive: true };
    const router = this.newRouter();
    this.router = router;
    const { kernel } = this;
    const work = kernel.random.fork(`valhalla ${this.builds} ${kernel.now}`);
    const owner = this.routerOwner;
    this.network.listen(
      "valhalla:8002",
      owner,
      (request) =>
        new Promise((resolve) => {
          const answer = router.handle(request);
          kernel.after(work.latency(12, 0.8), owner, "routes", () => resolve(answer));
        }),
    );
  }

  private swap({ routerDownS, restartTraffic }: { routerDownS: number; restartTraffic: boolean }) {
    this.upheavals++;
    this.upset("");
    const graph = this.build();
    this.graph = graph;
    this.install(graph);
    this.routerOwner.alive = false;
    this.network.dropped(this.routerOwner);
    this.router = undefined;
    this.after(routerDownS * 1000, "the router is back", () => {
      // the next graph came before: the router waits for that one
      if (this.graph !== graph) return;
      this.upset("");
      this.startRouter();
      if (restartTraffic) this.restart("stop", 3);
    });
  }

  // --- the traffic service ---------------------------------------------------------------------

  private async startTraffic(): Promise<void> {
    if (this.traffic?.alive) return;
    this.traffic = new SimProcess(this.around, {
      name: "traffic",
      entry: "apps/traffic/src/main.ts",
      env: {
        VALHALLA_URL: "http://valhalla:8002",
        TRAFFIC_TAR: TAR,
        TRAFFIC_STATE_DIR: "/bottle/traffic",
        TRAFFIC_SOURCES: "autobahn,ndw-speed,ndw-traveltime,ndw-closures",
      },
    });
    await this.traffic.start();
  }

  private restart(how: "kill" | "stop", downS: number): void {
    const { traffic } = this;
    this.upheavals++;
    this.upset("");
    if (!traffic?.alive) return;
    traffic.expected = true;
    if (how === "kill") traffic.kill();
    else {
      traffic.signal("SIGTERM");
      // Docker waits 10 seconds, then kills
      this.after(10_000, "docker kills", () => traffic.kill());
    }
    this.after((how === "stop" ? 10_000 : 0) + downS * 1000 + 1, "starts again", () => {
      this.upset("");
      return this.startTraffic();
    });
  }

  archiveSize(): { now: number; built: number } {
    return { now: statSync(this.files.at(TAR)).size, built: this.graph.trafficTar.length };
  }

  // --- the gateway -----------------------------------------------------------------------------

  /** Caddy: what the site's addresses lead to. */
  private gateway(request: WireRequest): Promise<WireResponse> | WireResponse {
    const url = new URL(request.url);
    const { pathname } = url;
    const forward = (host: string, path: string) =>
      new Promise<WireResponse>((resolve) => {
        const headers = {
          ...request.headers,
          "x-client-ip": `203.0.113.${1 + (request.from.length % 200)}`,
        };
        const ask = {
          ...request,
          url: `http://${host}${path}${url.search}`,
          headers,
          from: "gateway",
        };
        let done = false;
        const end = (answer: WireResponse) => {
          if (!done) resolve(answer);
          done = true;
        };
        this.network.send(ask, this.people, (answer) =>
          end(answer instanceof NetworkError ? page(502) : answer),
        );
        this.kernel.after(45_000, this.people, "gateway timeout", () => end(page(504)));
      });
    if (pathname.startsWith("/api/route/")) return forward("valhalla:8002", pathname.slice(10));
    if (pathname.startsWith("/api/traffic/")) return forward("traffic:8090", pathname.slice(12));
    if (pathname.startsWith("/api/search/"))
      return json({ type: "FeatureCollection", features: [] });
    if (pathname.startsWith("/api/transit/")) return json({ itineraries: [], direct: [] });
    // places, tiles …: not in this bottle yet
    return page(503);
  }

  private seen(request: WireRequest, answer: WireResponse | NetworkError): void {
    const minute = Math.floor(this.kernel.now / MIN);
    const last = this.minutes.get(request.from);
    const paths = last?.minute === minute ? last.paths : [];
    this.minutes.set(request.from, { minute, paths });
    paths.push(new URL(request.url).pathname);
    // the service reads all its feeds and matches them: only people's pages count
    if (/^[tpw]\d/.test(request.from))
      this.rules.check(
        "no-request-storm",
        paths.length <= STORM,
        `${request.from}|${minute}`,
        () => {
          const count = (path: string) => paths.filter((other) => other === path).length;
          const all = [...new Set(paths)].map((path) => `${count(path)} × ${path}`);
          return `${request.from} sends more than ${STORM} requests in one minute: ${all.join(", ")}`;
        },
      );
    if (!/^[tpw]\d/.test(request.from) || answer instanceof NetworkError) return;
    const { pathname } = new URL(request.url);
    if (answer.status < 400 || answer.status >= 500) return;
    // the router says 400 for "no way there" too: a person sees that as an answer
    const code = /"error_code":(\d+)/.exec(new TextDecoder().decode(answer.body))?.[1];
    this.rules.check(
      "pages-ask-properly",
      pathname.startsWith("/api/route/") && ["171", "442", "443", "444"].includes(code ?? ""),
      `${pathname}|${answer.status}|${code}`,
      () =>
        `${request.method} ${pathname} was refused with ${answer.status} (${code ?? "no code"}): ${new TextDecoder().decode(request.body ?? new Uint8Array()).slice(0, 300)}`,
    );
  }

  // --- looking at the services from outside ------------------------------------------------------

  private look(): void {
    this.honest();
    if (this.traffic?.alive && this.kernel.now - this.traffic.startedAt > 30 * MIN) {
      const { timers, files } = this.traffic.holds();
      this.rules.check(
        "nothing-piles-up",
        timers < 80 && files < 40,
        "traffic",
        () => `the traffic service has ${timers} timers and ${files} files open`,
      );
    }
    const box = "bbox=6.6,52.1,7.4,52.4&zoom=13";
    const paths = {
      sources: "/v1/sources",
      events: `/v1/events?${box}`,
      shapes: `/v1/flow/shapes?${box}`,
      speeds: `/v1/flow/speeds?${box}`,
    };
    const answers: Record<string, { status: number; body: unknown } | undefined> = {};
    let open = Object.keys(paths).length;
    let judged = false;
    const judge = () => {
      if (!judged && this.traffic?.alive) this.rules.api(answers);
      judged = true;
    };
    // one that never answers mustn't keep the others from being looked at
    for (const name of Object.keys(paths)) answers[name] = undefined;
    this.after(MIN, "the look is over", judge);
    for (const [name, path] of Object.entries(paths))
      this.network.send(
        {
          method: "GET",
          url: `http://traffic:8090${path}`,
          headers: {},
          body: null,
          from: "looker",
        },
        this.people,
        (answer) => {
          this.kernel.between.push(async () => {
            if (!(answer instanceof NetworkError)) {
              const text = await responseOf(answer).text();
              answers[name] = {
                status: answer.status,
                body: text.startsWith("{") ? JSON.parse(text) : text,
              };
            }
            if (--open === 0) judge();
          });
        },
      );
  }

  /** What the answers with each ETag had in them (a hash), and the last one's. */
  private readonly bodies = new Map<string, string>();
  private etag: string | undefined;
  /**
   * An address asked with the ETag of the last answer, and at once without it: one ETag means one
   * content, and "unchanged" that it is.
   */
  private honest(): void {
    const ask = (headers: Record<string, string>, then: (answer: WireResponse) => void) =>
      this.network.send(
        {
          method: "GET",
          url: "http://traffic:8090/v1/events?bbox=6.6,52.1,7.4,52.4&zoom=13",
          headers: { "x-client-ip": "203.0.113.251", ...headers },
          body: null,
          from: "looker",
        },
        this.people,
        (answer) => {
          if (!(answer instanceof NetworkError)) then(answer);
        },
      );
    const last = this.etag;
    const unchanged = (then: (is: boolean) => void) =>
      ask(last ? { "if-none-match": last } : {}, ({ status }) => then(status === 304));
    const lies = (what: string) => this.rules.check("etag-is-honest", false, "events", () => what);
    unchanged((was) =>
      ask({}, (whole) => {
        if (whole.status !== 200) return;
        const { etag } = whole.headers;
        if (!this.rules.check("etag-is-honest", !!etag, "none", () => "the events have no ETag"))
          return;
        this.etag = etag as string;
        const body = createHash("sha256").update(whole.body).digest("hex");
        if ((this.bodies.get(this.etag) ?? body) !== body)
          lies(`${etag}: another content than under this ETag before`);
        this.bodies.set(this.etag, body);
        // they may have changed between the two questions, but not twice
        if (last && was && etag !== last)
          unchanged((still) => {
            if (still) lies(`304 for ${last}, but the answer's ETag is ${etag}`);
          });
      }),
    );
  }

  /** Roads within reach of a detector on this one: the edge and those next to it, twice. */
  private readonly nearby = new Map<string, string[]>();
  near(key: string): string[] {
    let near = this.nearby.get(key);
    if (!near) {
      const { graph } = this;
      const all = new Set([key]);
      for (let i = 0; i < 2; i++)
        for (const k of [...all]) {
          const e = graph.byKey.get(k);
          if (!e) continue;
          for (const o of graph.out.get(e.to) ?? []) all.add(o.key);
          for (const o of graph.out.get(e.from) ?? []) all.add(o.opposite.key);
        }
      near = [...all];
      this.nearby.set(key, near);
    }
    return near;
  }

  /** Whether a closure has been in force (or not) for so long; undefined: it changed since. */
  steady(closure: Closure, now: number, ms: number): boolean | undefined {
    const is = this.truth.told(closure, now);
    for (let t = now - ms; t < now; t += MIN)
      if (this.truth.told(closure, t) !== is) return undefined;
    return is;
  }
}

const page = (status: number): WireResponse => ({
  status,
  headers: { "content-type": "text/html" },
  body: new TextEncoder().encode(
    "<!doctype html><html><body><h1>Wartungsarbeiten</h1></body></html>",
  ),
});
