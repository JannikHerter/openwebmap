import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Budget, type BudgetOptions, networkOf } from "../src/budget.ts";
import { siteUrl } from "../src/config.ts";
import { Lanes } from "../src/lanes.ts";
import { OFFERS, type Offer, parseOffers } from "../src/offers.ts";
import { type AppDeps, createApp, siteOf } from "../src/server.ts";

const upstreams = { geocoder: "http://geo", valhalla: "http://val" };
/** The amounts, which a test narrows. */
const amounts: BudgetOptions = {
  sitePerDay: 100,
  allPerDay: 1000,
  visitorBurst: 50,
  visitorPerSecond: 1,
  visitorPerDay: 1000,
};
/** What the limits say a question costs (apps/geocoder/src/limits.rs has the prices). */
const points: Record<string, number> = { "/search": 1, "/route/route": 5, "/route/isochrone": 40 };
const priced = (url: string) =>
  new Response(null, { headers: { "x-points": String(points[new URL(url).pathname] ?? 5) } });
const at = (lat: number, lon: number) => ({ lat, lon });

function setup(options: Partial<BudgetOptions> = {}, deps: Partial<AppDeps> = {}) {
  const asked: Array<{ url: URL; init: RequestInit }> = [];
  const prices: Array<{ url: URL; headers: Record<string, string> }> = [];
  const { fetch: answers = async () => Response.json({ features: [] }), ...others } = deps;
  const app = createApp({
    upstreams,
    offers: new Set<Offer>(OFFERS),
    live: false,
    limits: "http://limits",
    site: "https://api.example.org",
    budget: new Budget({ ...amounts, ...options }),
    traffic: new Budget(amounts),
    fetch: (async (url: string, init: RequestInit) => {
      if (url.startsWith("http://limits")) {
        prices.push({ url: new URL(url), headers: init.headers as Record<string, string> });
        return priced(url);
      }
      asked.push({ url: new URL(url), init });
      return answers(url, init);
    }) as typeof fetch,
    ...others,
  });
  const get = (path: string, site = "https://shop.example", visitor = "1.2.3.4") =>
    app.request(path, { headers: { origin: site, "x-client-ip": visitor } });
  const json = (body: object) => `json=${encodeURIComponent(JSON.stringify(body))}`;
  return { app, asked, prices, get, json };
}

describe("other sites' questions", () => {
  it("answers any site, with the credits in the answer", async () => {
    const { get, asked } = setup();
    const response = await get("/v0/search?q=Dam&lat=52&lon=4&debug=1");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.has("access-control-allow-credentials")).toBe(false);
    const body = (await response.json()) as { features: []; attribution: Array<{ name: string }> };
    expect(body.features).toEqual([]);
    expect(body.attribution[0]?.name).toContain("OpenStreetMap");
    // what isn't documented doesn't get through
    expect(asked[0]?.url.href).toBe("http://geo/api?q=Dam&lat=52&lon=4");
  });

  it("offers nothing until it is switched on", async () => {
    const { get, asked } = setup({}, { offers: parseOffers("") });
    expect((await get("/v0/search?q=Dam")).status).toBe(404);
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
      await get(`/v0/route?${json(body)}`);
      const sent = JSON.parse(String(asked[0]?.init.body));
      expect(sent.costing_options.auto.use_tolls).toBe(0);
      expect(sent.costing_options.auto.speed_types.includes("current")).toBe(live);
    }
  });

  it("asks for a ride as our own app does, or it would be a longer search and a higher price", async () => {
    const { get, json, asked } = setup();
    const body = { costing: "bicycle", locations: [at(52, 4), at(52.1, 4)] };
    const costing_options = { bicycle: { bicycle_type: "Road", speed_types: ["current"] } };
    await get(`/v0/route?${json({ ...body, costing_options })}`);
    expect(JSON.parse(String(asked[0]?.init.body)).costing_options).toEqual({
      bicycle: { bicycle_type: "Road" },
    });
  });

  it("passes on only what is documented of a route's question", async () => {
    const { get, json, asked } = setup();
    const locations = [{ ...at(52, 4), radius: 90_000, type: "break" }, at(52.1, 4)];
    const directions_options = { language: "de-DE" };
    await get(
      `/v0/route?${json({ costing: "auto", locations, directions_options, exclude_polygons: [[]] })}`,
    );
    const sent = JSON.parse(String(asked[0]?.init.body));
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
      expect((await get(`/v0/${path}?${json(body)}`)).status).toBe(400);
    expect((await get("/v0/route?json=[")).status).toBe(400);
    expect(asked).toEqual([]);
    expect((await get("/v0/search?q=Dam")).headers.get("ratelimit-remaining")).toBe("99");
  });

  it("asks the limits what a question costs, and counts that for the site", async () => {
    const { get, json, prices } = setup();
    const area = { costing: "auto", locations: [at(52, 4)], contours: [{ time: 60 }] };
    const response = await get(`/v0/isochrone?${json(area)}`);
    expect(response.headers.get("ratelimit-remaining")).toBe("60");
    expect(prices[0]?.url.pathname).toBe("/route/isochrone");
    const { "x-question": question = "", ...headers } = prices[0]?.headers ?? {};
    expect(headers).toEqual({ "x-client-ip": "1.2.3.4", "x-owm-lane": "background" });
    expect(JSON.parse(Buffer.from(question, "base64").toString())).toMatchObject(area);
  });

  it("asks nothing of our services for a visitor without points, or without a price", async () => {
    const services: string[] = [];
    let limits = new Response(null, { status: 429, headers: { "retry-after": "7" } });
    const own = createApp({
      upstreams,
      offers: new Set<Offer>(OFFERS),
      live: false,
      limits: "http://limits",
      site: "",
      budget: new Budget(amounts),
      traffic: new Budget(amounts),
      fetch: (async (url: string) => {
        if (url.startsWith("http://limits")) return limits;
        services.push(url);
        return Response.json({});
      }) as typeof fetch,
    });
    const refused = await own.request("/v0/search?q=a");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("7");
    limits = new Response(null);
    expect((await own.request("/v0/search?q=a")).status).toBe(503);
    limits = new Response(null, { status: 502 });
    expect((await own.request("/v0/search?q=a")).status).toBe(503);
    expect(services).toEqual([]);
  });

  it("lets a browser keep a search for a while, but no route: it leaves now", async () => {
    const { get, json } = setup();
    const kept = async (path: string) => (await get(path)).headers.get("cache-control");
    expect(await kept("/v0/search?q=Dam")).toBe("private, max-age=300");
    const route = json({ costing: "auto", locations: [at(52, 4), at(52.1, 4)] });
    expect(await kept(`/v0/route?${route}`)).toBe("no-store");
  });

  it("names a page with all credits that is there, on this server", async () => {
    const { get } = setup();
    const { attribution } = (await (await get("/v0/search?q=Dam")).json()) as {
      attribution: Array<{ url: string }>;
    };
    expect(attribution.map((a) => a.url)).toContain("https://api.example.org/legal-notice.html");
    expect(siteUrl("api.example.org")).toBe("https://api.example.org");
    expect(siteUrl("http://api.localhost:8080")).toBe("http://api.localhost:8080");
  });

  it("speaks of our services' refusals in its own words", async () => {
    let said = Response.json({ error_code: 442, error: "No path", status: "x" }, { status: 400 });
    const { get } = setup({}, { fetch: (async () => said) as unknown as typeof fetch });
    const refused = await get("/v0/search?q=Dam");
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: { code: "no_route", message: "No path" } });
    said = new Response("<h1>nginx</h1>", { status: 404 });
    expect(await (await get("/v0/search?q=Dam")).text()).not.toContain("nginx");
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
      const response = await get("/v0/search?q=Dam");
      expect(response.status).toBe(500);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("doesn't pass on our own services' errors", async () => {
    const { get } = setup(
      {},
      {
        fetch: (async () =>
          new Response("stack trace", { status: 500 })) as unknown as typeof fetch,
      },
    );
    const response = await get("/v0/search?q=Dam");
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
    expect((await setup().get("/compat/v0/maps.js")).status).toBe(404);
    const { app } = setup({}, { compatDir: dir });
    const get = (file: string, encoding = "") =>
      app.request(`/compat/v0/${file}`, { headers: { "accept-encoding": encoding } });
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
  it("keeps the files of the version before for pages that still have its script", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-compat-"));
    const kept = mkdtempSync(join(tmpdir(), "owm-kept-"));
    const deploy = (engine: string) => {
      rmSync(dir, { recursive: true });
      mkdirSync(dir);
      for (const name of ["maps.js", `engine-${engine}.js`]) writeFileSync(join(dir, name), engine);
      const { get } = setup({}, { compatDir: dir, keptDir: kept });
      return async (file: string) => {
        const response = await get(`/compat/v0/${file}`);
        return response.ok ? response.text() : response.status;
      };
    };
    deploy("one");
    const get = deploy("two");
    expect(await get("engine-one.js")).toBe("one");
    expect(await get("engine-two.js")).toBe("two");
    expect(await get("maps.js")).toBe("two");
    expect(await get("engine-..%2Ftwo.js")).toBe(404);
    const old = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(join(kept, "engine-one.js"), old, old);
    expect(await deploy("two")("engine-one.js")).toBe(404);
    // the 30 days begin when a version goes, however long it ran
    vi.useFakeTimers({ now: Date.now() + 40 * 86_400_000, toFake: ["Date"] });
    await get("maps.js");
    expect(await deploy("three")("engine-two.js")).toBe("two");
    vi.useRealTimers();
    for (const folder of [dir, kept]) rmSync(folder, { recursive: true });
  });

  it("counts the layer's megabytes for a site, but gives it the script", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-compat-"));
    for (const name of ["maps.js", "engine-a_b-1.js"])
      writeFileSync(join(dir, name), Buffer.alloc(400_000));
    const traffic = new Budget({ ...amounts, sitePerDay: 1 });
    const { get } = setup({}, { compatDir: dir, traffic, blocked: ["spam.example"] });
    const ask = (file: string, site?: string) => get(`/compat/v0/${file}`, site);
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await ask("engine-a_b-1.js")).status);
    expect(statuses).toEqual([200, 200, 429]);
    const refused = await ask("engine-a_b-1.js");
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(await refused.text()).toContain("amount of map data");
    expect((await ask("maps.js")).status).toBe(200);
    expect((await ask("engine-a_b-1.js", "https://club.example")).status).toBe(200);
    expect((await ask("engine-a_b-1.js", "https://www.spam.example")).status).toBe(403);
    rmSync(dir, { recursive: true });
  });

  it("gives the script, too, only within what all sites and one visitor have", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owm-compat-"));
    writeFileSync(join(dir, "maps.js"), Buffer.alloc(400_000));
    const load = async (options: object, times: number) => {
      const traffic = new Budget({ ...amounts, sitePerDay: 0, ...options });
      const { get } = setup({}, { compatDir: dir, traffic, blocked: ["spam.example"] });
      expect((await get("/compat/v0/maps.js", "https://spam.example")).status).toBe(403);
      const statuses = [];
      for (let i = 0; i < times; i++) statuses.push((await get("/compat/v0/maps.js")).status);
      return statuses;
    };
    // (a tenth more than the map has: 1.1 MB)
    expect(await load({ allPerDay: 1 }, 3)).toEqual([200, 200, 429]);
    expect(await load({ visitorBurst: 1, visitorPerSecond: 0 }, 3)).toEqual([200, 200, 429]);
    expect(await load({ allPerDay: 0 }, 1)).toEqual([429]);
    rmSync(dir, { recursive: true });
  });

  it("says yes or no for the map's files, by the bytes a browser asks for", async () => {
    const traffic = new Budget({ ...amounts, sitePerDay: 3 });
    const { app } = setup({}, { traffic, blocked: ["spam.example"] });
    const gate = async (range?: string, origin = "https://shop.example") => {
      const headers = { origin, "x-client-ip": "1.2.3.4", ...(range ? { "x-range": range } : {}) };
      return (await app.request("/gate", { headers })).status;
    };
    expect(await gate("bytes=0-1999999")).toBe(204);
    expect(await gate("bytes=0-1999999")).toBe(429);
    expect(await gate()).toBe(204);
    expect(await gate("bytes=0-9999999")).toBe(400);
    expect(await gate("bytes=9-0")).toBe(400);
    expect(await gate("bytes=0-9", "https://a.spam.example")).toBe(403);
    expect(await gate("bytes=0-9", "https://notspam.example")).toBe(204);
  });

  it("counts per site, whatever the visitor, and starts again the next day", async () => {
    let now = Date.UTC(2026, 11, 24, 23);
    const { get } = setup({ sitePerDay: 2, now: () => now });
    const ask = (site: string, visitor: string) => get("/v0/search?q=a", site, visitor);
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
    const ask = async (visitor: string) => (await get("/v0/search?q=a", undefined, visitor)).status;
    expect(await ask("2001:db8:7:1::1")).toBe(200);
    expect(await ask("2001:db8:7:2::1")).toBe(200);
    expect(await ask("2001:db8:7:3::1")).toBe(429);
    expect(await ask("2001:db8:8:3::1")).toBe(200);
  });

  it("takes nothing for a question it had no time for", async () => {
    const full = () => new Lanes(0, 0);
    const lanes = { search: full(), route: new Lanes(1, 0) };
    const { get, json } = setup(
      {},
      { lanes, fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch },
    );
    const route = json({ costing: "auto", locations: [at(52, 4), at(52.1, 4)] });
    for (const path of ["search?q=a", `route?${route}`]) {
      const busy = await get(`/v0/${path}`);
      expect(busy.status).toBe(503);
      expect(busy.headers.get("retry-after")).toBe("5");
    }
    const health = (await (await get("/health")).json()) as { today: { total: number } };
    expect(health.today.total).toBe(0);
  });

  it("but for one whose visitor hung up while waiting: holding the queue isn't free", async () => {
    const search = new Lanes(1, 1);
    const { app, get } = setup({}, { lanes: { search, route: new Lanes(1, 0) } });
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
      new Request("http://localhost/v0/search?q=a", { signal: gone.signal }),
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
    for (let i = 0; i < 5; i++) statuses.push((await get("/v0/search?q=a")).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect((await get("/v0/search?q=a", undefined, "9.9.9.9")).status).toBe(200);
  });

  it("nor with patience: a visitor has an amount for the day, too", async () => {
    let now = Date.UTC(2026, 0, 1);
    const { get } = setup({ visitorBurst: 5, visitorPerDay: 20, now: () => now });
    let answered = 0;
    for (let i = 0; i < 60; i++) {
      if ((await get("/v0/search?q=x")).ok) answered++;
      now += 1000;
    }
    expect(answered).toBe(20);
    expect((await get("/v0/search?q=x", undefined, "5.6.7.8")).status).toBe(200);
  });

  it("a refusal costs nothing: who waits as told gets the answer", async () => {
    let now = Date.UTC(2026, 11, 24);
    const { get, json } = setup({ visitorBurst: 40, visitorPerSecond: 1.6, now: () => now });
    const area = { costing: "auto", locations: [at(52, 4)], contours: [{ time: 60 }] };
    const plan = () => get(`/v0/isochrone?${json(area)}`);
    expect((await plan()).status).toBe(200);
    for (let i = 0; i < 4; i++) {
      now += 6_000;
      expect((await plan()).status).toBe(429);
    }
    now += 1_000;
    expect((await plan()).status).toBe(200);
  });

  it("gives a blocked site and its subdomains nothing", async () => {
    const { get, asked } = setup({}, { blocked: ["bad.example"] });
    for (const site of ["https://bad.example", "https://x.bad.example"])
      expect((await get("/v0/search?q=a", site)).status).toBe(403);
    expect((await get("/v0/search?q=a", "https://notbad.example")).status).toBe(200);
    expect(asked).toHaveLength(1);
  });

  it("made-up site names don't get around the amount for all", async () => {
    const { get } = setup({ allPerDay: 5 });
    const statuses = [];
    for (let i = 0; i < 7; i++)
      statuses.push((await get("/v0/search?q=a", `https://s${i}.example`, `1.1.1.${i}`)).status);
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
        lanes: { search: new Lanes(1, 0), route: new Lanes(1, 0) },
      },
    );
    expect((await get("/v0/search?q=a")).status).toBe(502);
    expect((await get("/v0/search?q=a")).status).toBe(502);
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
