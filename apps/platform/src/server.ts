import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { clientKey } from "@openwebmap/shared/limits";
import { REGION_BOX, REGION_CODES } from "@openwebmap/shared/region";
import type { Credit } from "@openwebmap/shared/transit-attribution";
import { type Context, Hono } from "hono";
import {
  BadRequest,
  type Question,
  type RouteAction,
  reverse,
  route,
  search,
  type Upstreams,
} from "./ask.ts";
import type { Budget, Refusal } from "./budget.ts";
import { Lanes } from "./lanes.ts";
import { credits, type Offer } from "./offers.ts";

export interface AppDeps {
  upstreams: Upstreams;
  offers: Set<Offer>;
  /** Points of work at our services. */
  budget: Budget;
  /** Megabytes of the map's files and the layer, which are what costs traffic. */
  traffic: Budget;
  /** The service that knows what a question costs (`geocoder limits`, ADR 0030). */
  limits: string;
  /** This server's address, for the credits. */
  site: string;
  /** Sites that get nothing, with their subdomains. */
  blocked?: readonly string[];
  /** Whether other sites' routes use the live traffic. */
  live: boolean;
  /** The folder with the built layer (packages/compat); none: it isn't served. */
  compatDir?: string;
  /** The folder where its earlier versions stay, so that a page that has their script finds the rest. */
  keptDir?: string;
  /** How many questions of all sites together may run at our services at once. */
  lanes?: Record<Offer, Lanes>;
  fetch?: typeof fetch;
}

/** Files of the layer with a hash in their name. */
const HASHED = /^[a-z]+-[\w-]+\.js$/;
/** The largest piece of the map's archives in one request: a tile has at most about one megabyte. */
const MAX_PIECE = 4_000_000;
/** What a small file of the map (letters, icons) counts, in megabytes. */
const SMALL_FILE = 0.1;
const TIMEOUT_MS = 20_000;
const MAX_ANSWER = 5_000_000;

/** All of it may be read by any site: no answer depends on who the visitor is, there are no cookies. */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "Retry-After, RateLimit-Limit, RateLimit-Remaining",
  "cross-origin-resource-policy": "cross-origin",
};

const SAY: Record<Refusal | "traffic" | "blocked", string> = {
  visitor: "Too many requests from this visitor. Try again in a moment.",
  site: "This site has used its free amount for today.",
  all: "The free amount for all sites is used up for today.",
  traffic: "This site has used its free amount of map data for today.",
  blocked: "This site can't use this server. The operator's contact is in the imprint.",
};

/** A host name's 253 characters, `https://` and a port. */
const MAX_ORIGIN = 253 + 8 + 6;

/**
 * The site that asks. Browsers set it for every request of another site, and scripts can't change it. A
 * program can, so nothing here may give more to whoever has the right name.
 */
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

/**
 * Two at a time, whatever comes. At the geocoder, which has a worker for every core, the others are
 * free for our own apps. At the router these two are among the places for searches nobody waits for
 * (VALHALLA_BACKGROUND_SEARCHES), which leave two of its threads free.
 */
export function defaultLanes(): Record<Offer, Lanes> {
  return { search: new Lanes(2, 64), route: new Lanes(2, 16) };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const ask = deps.fetch ?? fetch;
  const lanes = deps.lanes ?? defaultLanes();
  const CREDITS = credits(deps.site);
  const remoteOf = (c: Context) =>
    (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
      ?.remoteAddress;

  const fail = (status: number, code: string, message: string, headers = {}) =>
    Response.json({ error: { code, message } }, { status, headers: { ...CORS, ...headers } });

  const blocked = (site: string) =>
    deps.blocked?.some((name) => site === name || site.endsWith(`.${name}`)) ?? false;
  const refuse = (refused: keyof typeof SAY, retryAfter: number, headers = {}) =>
    fail(
      refused === "blocked" ? 403 : 429,
      refused === "traffic" ? "site" : refused,
      SAY[refused],
      { "cache-control": "no-store", "retry-after": String(retryAfter), ...headers },
    );
  const busy = () =>
    fail(503, "busy", "The server is busy. Try again in a moment.", { "retry-after": "5" });

  /** Counts megabytes for the map's files; why there are none left. */
  function traffic(c: Context, megabytes: number, script = false) {
    const site = siteOf(c.req.header("origin"));
    if (blocked(site)) return refuse("blocked", 86_400);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    const { refused, retryAfter } = deps.traffic.take(script ? undefined : site, client, megabytes);
    return refused && refuse(refused === "site" ? "traffic" : refused, retryAfter);
  }

  /**
   * What a question costs, from the service that also counts our own apps' visitors, so that one
   * address has one amount for both. Without its answer there is none: our apps go on without
   * limits then, other sites wait.
   */
  async function price({ price, body }: Question, client: string, signal: AbortSignal) {
    const response = await ask(`${deps.limits}${price}`, {
      signal,
      headers: {
        "x-client-ip": client,
        "x-owm-lane": "background",
        ...(body ? { "x-question": Buffer.from(body).toString("base64") } : {}),
      },
    });
    await response.body?.cancel();
    if (response.status === 429)
      return { retryAfter: Number(response.headers.get("retry-after")) || 60 };
    const points = Number(response.headers.get("x-points"));
    return response.ok && points > 0 ? { points } : undefined;
  }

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
    const site = siteOf(c.req.header("origin"));
    if (blocked(site)) return refuse("blocked", 86_400);
    const client = clientKey(c.req.header("x-client-ip"), remoteOf(c));
    // (the wait for a place counts, too)
    const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const cost = await price(question, c.req.header("x-client-ip") ?? "", signal).catch(
      () => undefined,
    );
    if (!cost) return busy();
    if (cost.points === undefined) return refuse("visitor", cost.retryAfter);
    const verdict = deps.budget.take(site, client, cost.points);
    const limits = {
      "ratelimit-limit": String(verdict.limit),
      "ratelimit-remaining": String(verdict.left),
    };
    if (verdict.refused) return refuse(verdict.refused, verdict.retryAfter, limits);

    // no time for it: it costs nothing
    const noTime = () => {
      verdict.giveBack?.();
      return busy();
    };
    const leave = await lanes[offer].enter(signal);
    // who hangs up while waiting has paid: or opening and dropping questions would hold the
    // queue for nothing
    if (!leave) return c.req.raw.signal.aborted ? c.body(null, 499 as 400) : noTime();
    try {
      const { url, body } = question;
      const response = await ask(url, {
        signal,
        ...(body ? { method: "POST", body, headers: { "content-type": "application/json" } } : {}),
      });
      const text = await response.text();
      if (text.length > MAX_ANSWER) return fail(502, "too_large", "The answer is too large.");
      if (response.status === 429 || response.status === 503) return noTime();
      if (response.status >= 500) return fail(502, "unavailable", "Not available right now.");
      if (!response.ok) {
        const { code, message } = refusal(text);
        return fail(400, code, message, limits);
      }
      return new Response(credited(text, CREDITS[offer]), {
        headers: {
          ...CORS,
          ...limits,
          "content-type": "application/json",
          // the same question by the same visitor soon after: from their browser. Never from a
          // cache on the way, which would learn what people look for. Not a route: it leaves now, or in this minute's traffic
          "cache-control": offer === "search" ? "private, max-age=300" : "no-store",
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
  app.get("/v0/search", (c) => answer(c, (p) => search(p, upstreams)));
  app.get("/v0/reverse", (c) => answer(c, (p) => reverse(p, upstreams)));
  const actions: Array<[string, RouteAction]> = [
    ["/v0/route", "route"],
    ["/v0/route/optimized", "optimized_route"],
    ["/v0/matrix", "sources_to_targets"],
    ["/v0/isochrone", "isochrone"],
  ];
  for (const [path, action] of actions)
    app.get(path, (c) => answer(c, (p) => route(action, p, upstreams, live)));

  /** What this server offers, for a site's program to read. */
  app.get("/v0/status", () =>
    Response.json(
      {
        version: 0,
        offers: [...deps.offers].map((offer) => ({
          offer,
          attribution: CREDITS[offer],
          busy: lanes[offer].busy,
        })),
        area: { countries: REGION_CODES, bounds: REGION_BOX },
        liveTraffic: live,
      },
      { headers: { ...CORS, "cache-control": "public, max-age=60" } },
    ),
  );
  // The gateway asks this before it sends a file of the map. Not reachable from outside.
  app.get("/gate", (c) => {
    const range = c.req.header("x-range");
    let megabytes = SMALL_FILE;
    if (range) {
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      const bytes = Number(last) - Number(first) + 1;
      if (!(bytes > 0 && bytes <= MAX_PIECE))
        return fail(400, "too_large", `Ask for at most ${MAX_PIECE} bytes at a time.`);
      megabytes = bytes / 1e6;
    }
    return traffic(c, megabytes) ?? c.body(null, 204);
  });
  // The layer for sites that come from the Google Maps JavaScript API. Its files' names carry a
  // hash, but for the script a site names: an hour, so that a correction reaches every site
  const layer = deps.compatDir ? layerFiles(deps.compatDir, deps.keptDir) : undefined;
  app.get("/compat/v0/:file", (c) => {
    const name = c.req.param("file");
    const file = layer?.(name);
    if (!file) return fail(404, "not_found", "There is nothing here.");
    const brotli = /\bbr\b/.test(c.req.header("accept-encoding") ?? "") ? file.br : undefined;
    // The script itself also goes to a site that has used its amount: without it the page's own code
    // stops, with it only the map stays away
    const refused = traffic(c, (brotli ?? file.raw).length / 1e6, name === "maps.js");
    if (refused) return refused;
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
  // not reachable from outside: the gateway only passes /v0 and /compat on
  app.get("/health", (c) =>
    c.json({ ok: true, today: deps.budget.report(), megabytes: deps.traffic.report() }),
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
const DAY_MS = 86_400_000;
const KEEP_MS = 30 * DAY_MS;
/**
 * The scripts of the build, read once: a megabyte or two. A browser may still have the script of the
 * version before, which names files this build doesn't have. So `kept` collects them all, and one stays
 * for 30 days after the last day its version was served.
 */
function layerFiles(dir: string, kept?: string) {
  const read = (from: string, name: string): { raw: Bytes; br?: Bytes } => {
    const bytes = (file: string) => new Uint8Array(readFileSync(join(from, file)));
    return {
      raw: bytes(name),
      ...(existsSync(join(from, `${name}.br`)) ? { br: bytes(`${name}.br`) } : {}),
    };
  };
  const names = readdirSync(dir);
  const now = new Map(
    names.filter((name) => name.endsWith(".js")).map((name) => [name, read(dir, name)]),
  );
  const own = names.filter((name) => HASHED.test(name.replace(/\.br$/, "")));
  let served = 0;
  /** Writes on them, once a day, that they are still in use. */
  const inUse = () => {
    if (!kept || Date.now() - served < DAY_MS) return;
    served = Date.now();
    for (const name of own) utimesSync(join(kept, name), new Date(served), new Date(served));
  };
  if (kept) {
    for (const name of own) {
      const copy = join(kept, name);
      if (existsSync(copy)) continue;
      writeFileSync(`${copy}.new`, readFileSync(join(dir, name)));
      renameSync(`${copy}.new`, copy);
    }
    inUse();
    for (const name of readdirSync(kept))
      if (Date.now() - statSync(join(kept, name)).mtimeMs > KEEP_MS) rmSync(join(kept, name));
  }
  return (name: string) => {
    inUse();
    return (
      now.get(name) ??
      (kept && HASHED.test(name) && existsSync(join(kept, name)) ? read(kept, name) : undefined)
    );
  };
}

/** Puts the credits into the answer's object, without reading all of it. */
export function credited(json: string, credits: Credit[]): string {
  const start = json.search(/\S/);
  if (start < 0 || json[start] !== "{") return json;
  const rest = json.slice(start + 1);
  const comma = /^\s*\}/.test(rest) ? "" : ",";
  return `{"attribution":${JSON.stringify(credits)}${comma}${rest}`;
}
