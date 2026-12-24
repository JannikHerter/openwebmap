import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Budget, type BudgetOptions, networkOf } from "../src/budget.ts";
import { parseSites } from "../src/config.ts";
import { Lanes } from "../src/lanes.ts";
import { OFFERS, type Offer, parseOffers } from "../src/offers.ts";
import { type AppDeps, createApp, siteOf } from "../src/server.ts";

const upstreams = { geocoder: "http://geo", valhalla: "http://val", transit: "http://tra" };
const at = (lat: number, lon: number) => ({ lat, lon });

function setup(options: Partial<BudgetOptions> = {}, deps: Partial<AppDeps> = {}) {
  const asked: URL[] = [];
  const app = createApp({
    upstreams,
    offers: new Set<Offer>(OFFERS),
    live: false,
    budget: new Budget({
      sitePerDay: 100,
      allPerDay: 1000,
      visitorBurst: 50,
      visitorPerSecond: 1,
      visitorPerDay: 1000,
      ...options,
    }),
    fetch: (async (url: string) => {
      asked.push(new URL(url));
      return Response.json({ features: [] });
    }) as typeof fetch,
    ...deps,
  });
  const get = (path: string, site = "https://shop.example", visitor = "1.2.3.4") =>
    app.request(path, { headers: { origin: site, "x-client-ip": visitor } });
  const json = (body: object) => `json=${encodeURIComponent(JSON.stringify(body))}`;
  return { app, asked, get, json };
}

describe("other sites' questions", () => {
  it("answers any site, with the credits in the answer", async () => {
    const { get, asked } = setup();
    const response = await get("/v1/search?q=Dam&lat=52&lon=4&debug=1");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.has("access-control-allow-credentials")).toBe(false);
    const body = (await response.json()) as { features: []; attribution: Array<{ name: string }> };
    expect(body.features).toEqual([]);
    expect(body.attribution[0]?.name).toContain("OpenStreetMap");
    // what isn't documented doesn't get through
    expect(asked[0]?.href).toBe("http://geo/api?q=Dam&lat=52&lon=4");
  });

  it("offers nothing until it is switched on", async () => {
    const { get, asked } = setup({}, { offers: parseOffers("") });
    expect((await get("/v1/search?q=Dam")).status).toBe(404);
    expect(asked).toEqual([]);
    expect(() => parseOffers("search,aerial")).toThrow("aerial");
  });

  it("leaves live traffic out of routes unless it is switched on", async () => {
    const body = {
      costing: "auto",
      locations: [at(52, 4), at(52.1, 4)],
      costing_options: { auto: { use_tolls: 0, speed_types: ["current"] } },
    };
    for (const live of [false, true]) {
      const { get, json, asked } = setup({}, { live });
      await get(`/v1/route?${json(body)}`);
      const sent = JSON.parse(asked[0]?.searchParams.get("json") ?? "");
      expect(sent.costing_options.auto.use_tolls).toBe(0);
      expect(sent.costing_options.auto.speed_types.includes("current")).toBe(live);
    }
  });

  it("passes on only what is documented of a route's question", async () => {
    const { get, json, asked } = setup();
    const locations = [{ ...at(52, 4), radius: 90_000, type: "break" }, at(52.1, 4)];
    const directions_options = { language: "de-DE" };
    await get(
      `/v1/route?${json({ costing: "auto", locations, directions_options, exclude_polygons: [[]] })}`,
    );
    const sent = JSON.parse(asked[0]?.searchParams.get("json") ?? "");
    expect(sent.locations).toEqual([{ ...at(52, 4), type: "break" }, at(52.1, 4)]);
    expect(sent.directions_options).toEqual(directions_options);
    expect(sent).not.toHaveProperty("exclude_polygons");
  });

  it("refuses what would hold the router for long, before it costs anything", async () => {
    const { get, json, asked } = setup();
    const many = Array.from({ length: 11 }, () => at(52, 4));
    for (const [path, body] of [
      ["route", { costing: "auto", locations: many }],
      ["route", { costing: "pedestrian", locations: [at(52, 4), at(53, 4)] }],
      ["route", { costing: "multimodal", locations: [at(52, 4), at(52, 5)] }],
      ["matrix", { costing: "auto", sources: many, targets: many }],
      ["isochrone", { costing: "auto", locations: [at(52, 4)], contours: [{ time: 240 }] }],
      ["isochrone", { costing: "auto", locations: [at(52, 4)], contours: [null] }],
      ["isochrone", { costing: "auto", locations: [at(52, 4)], contours: [{ time: "9" }] }],
      ["isochrone", { costing: "auto", locations: [at(52, 4)], contours: [{ distance: 26 }] }],
      ["isochrone", { costing: "auto", locations: [at(52, 4)] }],
      ["matrix", { costing: "auto", sources: [at(52, 4)], targets: [at(52, 13)] }],
      ["route", { costing: "motor_scooter", locations: [at(52, 4), at(52, 9)] }],
      ["route", { costing: "auto", locations: [at(52, 4), { lat: "x", lon: 4 }] }],
    ] as const)
      expect((await get(`/v1/${path}?${json(body)}`)).status).toBe(400);
    expect((await get("/v1/route?json=[")).status).toBe(400);
    expect((await get("/v1/transit/plan?fromPlace=a&toPlace=52,4")).status).toBe(400);
    expect(asked).toEqual([]);
    expect((await get("/v1/search?q=Dam")).headers.get("ratelimit-remaining")).toBe("99");
  });

  it("counts more for more work, by the way one moves", async () => {
    const { get, json } = setup({ sitePerDay: 10_000, allPerDay: 10_000, visitorPerDay: 10_000 });
    const cost = async (path: string, body: object, visitor: string) => {
      const site = `https://${visitor}.example`;
      const left = (await get(`/v1/${path}?${json(body)}`, site, visitor)).headers;
      return 10_000 - Number(left.get("ratelimit-remaining"));
    };
    // about 45 km
    const locations = [at(52, 4), at(52.4, 4)];
    expect(await cost("route", { costing: "auto", locations }, "a")).toBe(5);
    expect(await cost("route", { costing: "bicycle", locations }, "b")).toBe(10);
    expect(await cost("route", { costing: "pedestrian", locations }, "c")).toBe(25);
    const ten = Array.from({ length: 10 }, (_, i) => at(52 + i / 100, 4));
    expect(await cost("route", { costing: "auto", locations: ten }, "d")).toBe(5);
    expect(await cost("route/optimized", { costing: "auto", locations: ten }, "e")).toBe(55);
    expect(await cost("matrix", { costing: "auto", sources: ten, targets: ten }, "f")).toBe(50);
  });

  it("speaks of our services' refusals in its own words", async () => {
    let said = Response.json({ error_code: 442, error: "No path", status: "x" }, { status: 400 });
    const { get } = setup({}, { fetch: (async () => said) as unknown as typeof fetch });
    const refused = await get("/v1/search?q=Dam");
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: { code: "no_route", message: "No path" } });
    said = new Response("<h1>nginx</h1>", { status: 404 });
    expect(await (await get("/v1/search?q=Dam")).text()).not.toContain("nginx");
  });

  it("answers other sites even when it stumbles itself", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const budget = {
      take: () => {
        throw new Error("oh");
      },
    } as unknown as Budget;
    const { get } = setup({}, { budget });
    for (let i = 0; i < 3; i++) {
      const response = await get("/v1/search?q=Dam");
      expect(response.status).toBe(500);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("tells the transit service who asks, for its own limits, and nobody else", async () => {
    const heads: unknown[] = [];
    const { get } = setup(
      {},
      {
        fetch: (async (_url: string, init: RequestInit) => {
          heads.push(init.headers);
          return Response.json({});
        }) as typeof fetch,
      },
    );
    await get("/v1/transit/plan?fromPlace=52,4&toPlace=52.1,4.1");
    await get("/v1/search?q=Dam");
    expect(heads).toEqual([{ "x-client-ip": "1.2.3.4" }, undefined]);
  });

  it("doesn't pass on our own services' errors", async () => {
    const { get } = setup(
      {},
      {
        fetch: (async () =>
          new Response("stack trace", { status: 500 })) as unknown as typeof fetch,
      },
    );
    const response = await get("/v1/search?q=Dam");
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("stack");
  });
});

describe("the layer's script", () => {
  it("is there only when it is switched on, and is asked for again after an hour", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-compat-"));
    writeFileSync(join(dir, "maps.js"), "plain");
    writeFileSync(join(dir, "maps.js.br"), "small");
    writeFileSync(join(dir, "engine-abc.js"), "engine");
    writeFileSync(join(dir, "engine.json"), "{}");
    expect((await setup().get("/compat/v1/maps.js")).status).toBe(404);
    const { app } = setup({}, { compatDir: dir });
    const get = (file: string, encoding = "") =>
      app.request(`/compat/v1/${file}`, { headers: { "accept-encoding": encoding } });
    const script = await get("maps.js", "gzip, br");
    expect(script.headers.get("content-encoding")).toBe("br");
    expect(script.headers.get("cache-control")).toContain("max-age=3600");
    expect(await script.text()).toBe("small");
    expect(await (await get("maps.js")).text()).toBe("plain");
    expect((await get("engine-abc.js")).headers.get("cache-control")).toContain("immutable");
    expect((await get("engine.json")).status).toBe(404);
    expect((await get("..%2Fpackage.json")).status).toBe(404);
    rmSync(dir, { recursive: true });
  });
});

describe("limits", () => {
  it("counts a site's first map views, not its script", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-compat-"));
    for (const name of ["maps.js", "engine-a_b-1.js", "de-1.js"])
      writeFileSync(join(dir, name), "");
    const maps = new Budget({
      sitePerDay: 1,
      allPerDay: 9,
      visitorBurst: 9,
      visitorPerSecond: 1,
      visitorPerDay: 9,
    });
    const { get } = setup({}, { compatDir: dir, maps });
    const status = async (file: string, site?: string) =>
      (await get(`/compat/v1/${file}`, site)).status;
    expect(await status("engine-a_b-1.js")).toBe(200);
    expect(await status("engine-a_b-1.js", "https://club.example")).toBe(200);
    const refused = await get("/compat/v1/engine-a_b-1.js");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.text()).toContain("amount of maps");
    expect(await status("maps.js")).toBe(200);
    expect(await status("de-1.js")).toBe(200);
    rmSync(dir, { recursive: true });
  });

  it("counts per site, whatever the visitor, and starts again the next day", async () => {
    let now = Date.UTC(2026, 11, 24, 23);
    const { get } = setup({ sitePerDay: 2, now: () => now });
    const ask = (site: string, visitor: string) => get("/v1/search?q=a", site, visitor);
    expect((await ask("https://shop.example", "1.1.1.1")).status).toBe(200);
    expect((await ask("https://www.shop.example", "2.2.2.2")).status).toBe(200);
    const refused = await ask("https://shop.example", "3.3.3.3");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(refused.headers.get("access-control-allow-origin")).toBe("*");
    expect((await ask("https://club.example", "3.3.3.3")).status).toBe(200);
    now += 3_600_000;
    expect((await ask("https://shop.example", "1.1.1.1")).status).toBe(200);
  });

  it("takes only what can be a host name for a site", () => {
    expect(siteOf("https://www.Shop.example:8443")).toBe("shop.example");
    expect(siteOf(`https://${"a".repeat(15_000)}.example`)).toBe("(no site)");
    expect(siteOf("null")).toBe("(no site)");
  });

  it("counts a home's whole network as one visitor for the day", async () => {
    expect(networkOf("2001:db8:7:12ab::/64")).toBe("2001:db8:7:1200::/56");
    expect(networkOf("2001:db8:7:ab::/64")).toBe("2001:db8:7:0000::/56");
    expect(networkOf("1.2.3.4")).toBe("1.2.3.4");
    const { get } = setup({ visitorPerDay: 2 });
    const ask = async (visitor: string) => (await get("/v1/search?q=a", undefined, visitor)).status;
    expect(await ask("2001:db8:7:1::1")).toBe(200);
    expect(await ask("2001:db8:7:2::1")).toBe(200);
    expect(await ask("2001:db8:7:3::1")).toBe(429);
    expect(await ask("2001:db8:8:3::1")).toBe(200);
  });

  it("takes nothing for a question it had no time for", async () => {
    const full = () => new Lanes(0, 0);
    const lanes = { search: full(), route: new Lanes(1, 0), transit: full() };
    const { get, json } = setup(
      {},
      { lanes, fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch },
    );
    const route = json({ costing: "auto", locations: [at(52, 4), at(52.1, 4)] });
    for (const path of ["search?q=a", `route?${route}`]) {
      const busy = await get(`/v1/${path}`);
      expect(busy.status).toBe(503);
      expect(busy.headers.get("retry-after")).toBe("5");
    }
    const health = (await (await get("/health")).json()) as { today: { total: number } };
    expect(health.today.total).toBe(0);
  });

  it("but for one whose visitor hung up while waiting: holding the queue isn't free", async () => {
    const search = new Lanes(1, 1);
    const { app, get } = setup(
      {},
      { lanes: { search, route: new Lanes(1, 0), transit: new Lanes(1, 0) } },
    );
    await search.enter(new AbortController().signal);
    const inQueue = new Promise<void>((resolve) => {
      const enter = search.enter.bind(search);
      search.enter = (signal) => {
        const entered = enter(signal);
        resolve();
        return entered;
      };
    });
    const gone = new AbortController();
    const waiting = app.request(
      new Request("http://localhost/v1/search?q=a", { signal: gone.signal }),
    );
    await inQueue;
    gone.abort();
    await waiting;
    const health = (await (await get("/health")).json()) as { today: { total: number } };
    expect(health.today.total).toBe(1);
  });

  it("one visitor can't use up a site's amount", async () => {
    const { get } = setup({ visitorBurst: 3 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await get("/v1/search?q=a")).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect((await get("/v1/search?q=a", undefined, "9.9.9.9")).status).toBe(200);
  });

  it("nor with patience: a visitor has an amount for the day, too", async () => {
    let now = Date.UTC(2026, 0, 1);
    const { get } = setup({ visitorBurst: 5, visitorPerDay: 20, now: () => now });
    let answered = 0;
    for (let i = 0; i < 60; i++) {
      if ((await get("/v1/search?q=x")).ok) answered++;
      now += 1000;
    }
    expect(answered).toBe(20);
    expect((await get("/v1/search?q=x", undefined, "5.6.7.8")).status).toBe(200);
  });

  it("a refusal costs nothing: who waits as told gets the answer", async () => {
    let now = Date.UTC(2026, 11, 24);
    const { get } = setup({ visitorBurst: 25, now: () => now });
    const plan = () => get("/v1/transit/plan?fromPlace=52,4&toPlace=52.1,4.1");
    expect((await plan()).status).toBe(200);
    for (let i = 0; i < 4; i++) {
      now += 6_000;
      expect((await plan()).status).toBe(429);
    }
    now += 1_000;
    expect((await plan()).status).toBe(200);
  });

  it("knows sites with another amount, and blocked ones", async () => {
    const sites = parseSites(
      '{"www.big.example": {"points": 500}, "bad.example": {"points": 0, "maps": 0}}',
    );
    expect(sites.maps.get("bad.example")?.perDay).toBe(0);
    expect(() => parseSites('{"a.example": {"perDay": 1}}')).toThrow("points");
    const { get } = setup({ sites: sites.points });
    const big = await get("/v1/search?q=a", "https://big.example");
    expect(big.headers.get("ratelimit-limit")).toBe("500");
    expect((await get("/v1/search?q=a", "https://bad.example")).status).toBe(403);
  });

  it("made-up site names don't get around the amount for all", async () => {
    const { get } = setup({ allPerDay: 5 });
    const statuses = [];
    for (let i = 0; i < 7; i++)
      statuses.push((await get("/v1/search?q=a", `https://s${i}.example`, `1.1.1.${i}`)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(5);
  });
});

describe("Lanes", () => {
  it("lets few run and few wait, and forgets who has gone", async () => {
    const lanes = new Lanes(1, 1);
    const [first, second] = [new AbortController(), new AbortController()];
    const leave = await lanes.enter(first.signal);
    const waiting = lanes.enter(second.signal);
    expect(await lanes.enter(first.signal)).toBeUndefined();
    second.abort();
    expect(await waiting).toBeUndefined();
    const next = lanes.enter(first.signal);
    leave?.();
    const done = await next;
    expect(done).toBeTypeOf("function");
    done?.();
    expect(await lanes.enter(first.signal)).toBeTypeOf("function");
  });
  it("are left when the answer fails", async () => {
    const failing = vi.fn(async () => {
      throw new Error("down");
    });
    const { get } = setup(
      {},
      {
        fetch: failing as unknown as typeof fetch,
        lanes: { search: new Lanes(1, 0), route: new Lanes(1, 0), transit: new Lanes(1, 0) },
      },
    );
    expect((await get("/v1/search?q=a")).status).toBe(502);
    expect((await get("/v1/search?q=a")).status).toBe(502);
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
