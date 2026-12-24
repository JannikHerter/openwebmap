import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { clientKey } from "@openwebmap/shared/limits";
import { REGION_BOX, REGION_CODES } from "@openwebmap/shared/region";
import { type Context, Hono } from "hono";
import {
  BadRequest,
  type Question,
  type RouteAction,
  reverse,
  route,
  search,
  transit,
  type Upstreams,
} from "./ask.ts";
import { type Budget, COST, type Refusal } from "./budget.ts";
import { Lanes } from "./lanes.ts";
import { CREDITS, type Offer } from "./offers.ts";

export interface AppDeps {
  upstreams: Upstreams;
  offers: Set<Offer>;
  budget: Budget;
  /**
   * How many maps a site may start in a day: one for each time a browser fetches the engine, so
   * once per visitor and site until its cache forgets it. Those first views are what costs
   * traffic (docs/research/2026-12-open-platform.md).
   */
  maps?: Budget;
  /** Whether other sites' routes use the live traffic. */
  live: boolean;
  /** The folder with the built layer (packages/compat); none: it isn't served. */
  compatDir?: string;
  /** How many questions of all sites together may run at our services at once. */
  lanes?: Record<Offer, Lanes>;
  fetch?: typeof fetch;
}

/** The big file of the layer, which a page fetches once it shows a map. */
const ENGINE = /^engine-[\w-]+\.js$/;
const TIMEOUT_MS = 20_000;
const MAX_ANSWER = 5_000_000;

/** All of it may be read by any site: no answer depends on who the visitor is, there are no cookies. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "Retry-After, RateLimit-Limit, RateLimit-Remaining",
  "cross-origin-resource-policy": "cross-origin",
};

const SAY: Record<Refusal | "maps", string> = {
  visitor: "Too many requests from this visitor. Try again in a moment.",
  site: "This site has used its free amount for today.",
  all: "The free amount for all sites is used up for today.",
  maps: "This site has used its free amount of maps for today.",
  blocked: "This site can't use this server. The operator's contact is in the imprint.",
};

/** A host name's 253 characters, `https://` and a port. */
const MAX_ORIGIN = 253 + 8 + 6;

/** The site that asks: browsers set it for every request of another site, and scripts can't change it. */
export function siteOf(origin: string | undefined): string {
  // (no host name is longer: made-up ones of many kilobytes would fill the memory)
  if (!origin || origin === "null" || origin.length > MAX_ORIGIN) return "(no site)";
  try {
    return new URL(origin).hostname.toLowerCase().replace(/^www\./, "") || "(no site)";
  } catch {
    return "(no site)";
  }
}

/** Valhalla's numbers for "no way there" and "no street near this place". */
const NO_ROUTE = new Set([170, 171, 441, 442]);
const TOO_FAR = 154;

/**
 * What one of our services didn't like about a question, in our own form: which program answers
 * behind an interface may change, the interface's errors may not.
 */
function refusal(text: string): { code: string; message: string } {
  let said: { error?: unknown; message?: unknown; error_code?: unknown } | null = null;
  try {
    said = JSON.parse(text);
  } catch {
    // not JSON: nothing of it is passed on
  }
  const message = [said?.error, said?.message].find((m) => typeof m === "string") as
    | string
    | undefined;
  const number = Number(said?.error_code);
  return {
    code: NO_ROUTE.has(number) ? "no_route" : number === TOO_FAR ? "too_far" : "bad_request",
    message: message?.slice(0, 200) ?? "This question can't be answered.",
  };
}

export function defaultLanes(): Record<Offer, Lanes> {
  return { search: new Lanes(16, 64), route: new Lanes(2, 16), transit: new Lanes(1, 4) };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const ask = deps.fetch ?? fetch;
  const lanes = deps.lanes ?? defaultLanes();
  const remoteOf = (c: Context) =>
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
      ?.remoteAddress;

  const fail = (status: number, code: string, message: string, headers = {}) =>
    Response.json({ error: { code, message } }, { status, headers: { ...CORS, ...headers } });

  async function answer(c: Context, make: (params: URLSearchParams) => Question) {
    let question: Question;
    try {
      question = make(new URL(c.req.url).searchParams);
    } catch (error) {
      if (error instanceof BadRequest) return fail(400, error.code, error.message);
      throw error;
    }
    const { offer } = question;
    if (!deps.offers.has(offer))
      return fail(404, "not_offered", `This server doesn't offer "${offer}" to other sites.`);
    const verdict = deps.budget.take(
      siteOf(c.req.header("origin")),
      clientKey(c.req.header("x-client-ip"), remoteOf(c)),
      COST[offer] * question.weight,
    );
    const limits = {
      "ratelimit-limit": String(verdict.limit),
      "ratelimit-remaining": String(verdict.left),
    };
    if (verdict.refused)
      return fail(
        verdict.refused === "blocked" ? 403 : 429,
        verdict.refused,
        SAY[verdict.refused],
        {
          ...limits,
          "retry-after": String(verdict.retryAfter),
        },
      );

    // no time for it: it costs nothing
    const busy = () => {
      verdict.giveBack?.();
      return fail(503, "busy", "The server is busy. Try again in a moment.", {
        "retry-after": "5",
      });
    };
    // (the wait for a place counts, too)
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const leave = await lanes[offer].enter(signal);
    // who hangs up while waiting has paid: or opening and dropping questions would hold the
    // queue for nothing
    if (!leave) return c.req.raw.signal.aborted ? c.body(null, 499 as 400) : busy();
    try {
      const client = c.req.header("x-client-ip");
      const response = await ask(question.url, {
        signal,
        // the transit service has limits per visitor of its own
        ...(offer === "transit" && client ? { headers: { "x-client-ip": client } } : {}),
      });
      const text = await response.text();
      if (text.length > MAX_ANSWER) return fail(502, "too_large", "The answer is too large.");
      if (response.status === 429 || response.status === 503) return busy();
      if (response.status >= 500) return fail(502, "unavailable", "Not available right now.");
      if (!response.ok) {
        const { code, message } = refusal(text);
        return fail(400, code, message, limits);
      }
      return new Response(credited(text, offer), {
        headers: {
          ...CORS,
          ...limits,
          "content-type": "application/json",
          // the same question by the same visitor soon after: from their browser. Never from a
          // cache on the way, which would learn what people look for
          "cache-control": "private, max-age=300",
        },
      });
    } catch (error) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 400);
      const slow = error instanceof Error && error.name === "TimeoutError";
      return fail(slow ? 504 : 502, slow ? "timeout" : "unavailable", "Not available right now.");
    } finally {
      leave();
    }
  }

  const { upstreams, live } = deps;
  app.get("/v1/search", (c) => answer(c, (p) => search(p, upstreams)));
  app.get("/v1/reverse", (c) => answer(c, (p) => reverse(p, upstreams)));
  const actions: Array<[string, RouteAction]> = [
    ["/v1/route", "route"],
    ["/v1/route/optimized", "optimized_route"],
    ["/v1/matrix", "sources_to_targets"],
    ["/v1/isochrone", "isochrone"],
  ];
  for (const [path, action] of actions)
    app.get(path, (c) => answer(c, (p) => route(action, p, upstreams, live)));
  app.get("/v1/transit/plan", (c) => answer(c, (p) => transit(p, upstreams)));

  /** What this server offers, for a site's program to read. */
  app.get("/v1/status", () =>
    Response.json(
      {
        version: 1,
        offers: [...deps.offers].map((offer) => ({
          offer,
          points: COST[offer],
          attribution: CREDITS[offer],
          busy: lanes[offer].busy,
        })),
        area: { countries: REGION_CODES, bounds: REGION_BOX },
        liveTraffic: live,
      },
      { headers: { ...CORS, "cache-control": "public, max-age=60" } },
    ),
  );
  // The layer for sites that come from the Google Maps JavaScript API. Its files' names carry a
  // hash, but for the script a site names: an hour, so that a correction reaches every site
  const layer = deps.compatDir ? layerFiles(deps.compatDir) : undefined;
  app.get("/compat/v1/:file", (c) => {
    const name = c.req.param("file");
    const file = layer?.get(name);
    if (!file) return fail(404, "not_found", "There is nothing here.");
    if (deps.maps && ENGINE.test(name)) {
      const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
      const { refused, retryAfter } = deps.maps.take(siteOf(c.req.header("origin")), client, 1);
      if (refused)
        return fail(
          refused === "blocked" ? 403 : 429,
          refused,
          SAY[refused === "site" ? "maps" : refused],
          { "retry-after": String(retryAfter), "cache-control": "no-store" },
        );
    }
    const brotli = /\bbr\b/.test(c.req.header("accept-encoding") ?? "") ? file.br : undefined;
    return new Response(brotli ?? file.raw, {
      headers: {
        ...CORS,
        "content-type": "text/javascript; charset=utf-8",
        "cache-control":
          name === "maps.js"
            ? "public, max-age=3600, stale-while-revalidate=86400"
            : "public, max-age=31536000, immutable",
        vary: "Accept-Encoding",
        ...(brotli ? { "content-encoding": "br" } : {}),
      },
    });
  });
  app.options(
    "*",
    () =>
      new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } }),
  );
  // not reachable from outside: the gateway only passes /v1 on
  app.get("/health", (c) =>
    c.json({ ok: true, today: deps.budget.report(), maps: deps.maps?.report() }),
  );
  let told = 0;
  app.onError((error) => {
    // once a minute: whoever finds such a question can ask it a thousand times
    if (Date.now() - told > 60_000) {
      told = Date.now();
      console.error(new Date().toISOString(), error);
    }
    return fail(500, "internal", "Something went wrong here.");
  });
  app.notFound(() => fail(404, "not_found", "There is nothing here."));
  return app;
}

type Bytes = Uint8Array<ArrayBuffer>;
/** The scripts of the build, read once: a megabyte or two. */
function layerFiles(dir: string): Map<string, { raw: Bytes; br?: Bytes }> {
  const read = (name: string) => new Uint8Array(readFileSync(join(dir, name)));
  const names = readdirSync(dir);
  return new Map(
    names
      .filter((name) => name.endsWith(".js"))
      .map((name) => [
        name,
        { raw: read(name), ...(names.includes(`${name}.br`) ? { br: read(`${name}.br`) } : {}) },
      ]),
  );
}

/** Puts the credits into the answer's object, without reading all of it. */
export function credited(json: string, offer: Offer): string {
  const start = json.search(/\S/);
  if (start < 0 || json[start] !== "{") return json;
  const rest = json.slice(start + 1);
  const comma = /^\s*\}/.test(rest) ? "" : ",";
  return `{"attribution":${JSON.stringify(CREDITS[offer])}${comma}${rest}`;
}
