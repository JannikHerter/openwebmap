/**
 * Runs inside the container (run.sh): opens each project's page with the recorder or with our
 * script in place of the maps script, does its steps, and writes what happened and a picture.
 * What a project needs is in `<project>.host/run.json` beside it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, request } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";

const { chromium } = createRequire("/opt/runner/package.json")(
  "playwright-core",
) as typeof import("@playwright/test");

interface Step {
  click?: string;
  fill?: string;
  select?: string;
  key?: string;
  on?: string;
  with?: string;
  /** An event on one of the page's objects: class, which one, event. */
  fire?: [string, number, string];
}
interface Spec {
  kind: string;
  path: string;
  roots: Array<{ at?: string; dir: string }>;
  answers?: Record<string, { type?: string; body: unknown }>;
  spa?: boolean;
  steps?: Step[];
}
/** The interface of the recorder and of probe.js. */
interface Act {
  instances: Record<string, object[]>;
  counts(): Record<string, number>;
  listeners(): Array<[string, number, string]>;
  fire(name: string, i: number, event: string): void;
  state(name: string, i: number): object;
  shown?(): object[];
  ready?(): boolean;
}
type Page = Window & { __act?: Act; __rec?: { unknown?: object } };

const [mode = "after", only = ""] = process.argv.slice(2);
const GATEWAY = 18200;
const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  json: "application/json",
  geojson: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  xml: "text/xml",
  kml: "text/xml",
  csv: "text/csv",
  txt: "text/plain",
};
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const GOOGLE =
  /(^|\.)(google\.[a-z.]+|googleapis\.com|gstatic\.com|googleusercontent\.com|ggpht\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|goo\.gl|youtube\.com)$/;

const listen = (handler: RequestListener, port = 0) =>
  new Promise<number>((resolve) => {
    const server = createServer(handler);
    server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });

// our gateway, from the socket to a port as a real origin of its own
await listen((q, s) => {
  const { host: _, ...headers } = q.headers;
  q.pipe(
    request({ socketPath: "/socket/gateway.sock", path: q.url, method: q.method, headers }, (r) => {
      s.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(s);
    }).on("error", () => s.writeHead(502).end()),
  );
}, GATEWAY);

const recorder =
  mode === "before"
    ? readFileSync("/recorder/recorder.js", "utf8").replace(
        "= __MODEL__;",
        () => `= ${readFileSync("/recorder/model.json", "utf8")};`,
      )
    : "";
const probe = readFileSync("/eval/probe.js", "utf8");

/** (Runs in the page.) When the page has the function: this script is here sooner than a real one. */
function callThePage(callback: string | null) {
  if (!callback) return;
  const find = () => callback.split(".").reduce<unknown>((o, k) => (o as never)?.[k], window);
  const run = (last = false) => {
    const f = find();
    if (typeof f === "function") f();
    else if (last || document.readyState === "complete") throw new Error("callback missing");
    else window.addEventListener("load", () => run(true), { once: true });
  };
  setTimeout(() => {
    if (document.readyState === "loading" && typeof find() !== "function")
      document.addEventListener("DOMContentLoaded", () => run(), { once: true });
    else run();
  });
}

/** What the maps script's address answers with. `callback` is called as the API does. */
async function script(url: URL): Promise<string> {
  const callback = url.searchParams.get("callback");
  if (mode === "before")
    return `${recorder}\n;(${callThePage.toString()})(${JSON.stringify(callback)})`;
  const core = await (await fetch(`http://127.0.0.1:${GATEWAY}/compat/v1/maps.js`)).text();
  // the one line that changes: our address instead of the old one, the rest of it as it was
  const src = `http://127.0.0.1:${GATEWAY}/compat/v1/maps.js${url.search}`;
  if (!core.includes("document.currentScript")) throw new Error("the layer changed: see run.ts");
  return `${core.replace("document.currentScript", () => `({src:${JSON.stringify(src)}})`)}\n${probe}`;
}

const list = readdirSync("/corpus")
  .filter((d) => existsSync(join("/corpus", `${d}.host`, "run.json")))
  .filter((d) => !only || only.split(",").some((o) => d.startsWith(o)));
mkdirSync("/out", { recursive: true });
const browser = await chromium.launch({
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});

function projectServer(spec: Spec): RequestListener {
  const roots = spec.roots.map((r) => ({ at: r.at ?? "/", dir: join("/corpus", r.dir) }));
  return (q, s) => {
    const send = (type: string, body: string | Buffer) => {
      s.writeHead(200, { "content-type": type });
      s.end(body);
    };
    const path = decodeURIComponent(new URL(q.url ?? "/", "http://x").pathname);
    const answer = spec.answers?.[path];
    if (answer)
      return send(
        answer.type ?? "application/json",
        typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body),
      );
    for (const r of roots) {
      if (!path.startsWith(r.at)) continue;
      let f = normalize(join(r.dir, path.slice(r.at.length)));
      if (!f.startsWith(r.dir.replace(/\/$/, ""))) continue;
      if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
      if (existsSync(f) && statSync(f).isFile())
        return send(
          MIME[extname(f).slice(1).toLowerCase()] ?? "application/octet-stream",
          readFileSync(f),
        );
    }
    if (spec.spa && roots[0])
      return send(MIME.html as string, readFileSync(join(roots[0].dir, "index.html")));
    s.writeHead(404).end();
  };
}

async function open(id: string) {
  const spec = JSON.parse(readFileSync(join("/corpus", `${id}.host`, "run.json"), "utf8")) as Spec;
  if (spec.kind === "not-runnable") return;
  const origin = `http://127.0.0.1:${await listen(projectServer(spec))}`;
  const errors: string[] = [];
  const log: string[] = [];
  const google = new Set<string>();
  const missing = new Set<string>();
  const notFound = new Set<string>();
  let loaded = 0;
  const context = await browser.newContext({
    viewport: { width: 1200, height: 800 },
    geolocation: { latitude: 52.52, longitude: 13.4 },
    permissions: ["geolocation"],
    locale: "en-US",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) =>
    errors.push(
      String(e.stack ?? e)
        .split("\n")
        .slice(0, 5)
        .join(" | ")
        .slice(0, 600),
    ),
  );
  page.on("console", (m) => {
    if (m.type() === "error" || m.text().includes("OpenWebMap")) log.push(m.text().slice(0, 300));
  });
  page.on("dialog", (d) => {
    log.push(`dialog: ${d.message().slice(0, 100)}`);
    d.accept().catch(() => {});
  });
  page.on("response", (r) => {
    if (r.status() === 404 && r.url().startsWith(origin))
      notFound.add(r.url().slice(origin.length));
  });
  const open = new Set<string>();
  page.on("request", (r) => open.add(r.url()));
  page.on("requestfinished", (r) => open.delete(r.url()));
  page.on("requestfailed", (r) => open.delete(r.url()));
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const type = route.request().resourceType();
    if (url.hostname === "127.0.0.1" || !/^https?:$/.test(url.protocol)) return route.continue();
    const isMaps =
      /^maps\.google(apis)?\.[a-z.]+$/.test(url.hostname) &&
      /^\/maps\/api\/js\/?$/.test(url.pathname);
    if (isMaps || (url.hostname.endsWith("google.com") && url.pathname.startsWith("/jsapi"))) {
      loaded++;
      return route.fulfill({ contentType: "text/javascript", body: await script(url) });
    }
    if (GOOGLE.test(url.hostname) && !url.hostname.startsWith("ajax."))
      google.add(url.host + url.pathname.slice(0, 60));
    if (type === "image") return route.fulfill({ contentType: "image/png", body: PIXEL });
    const file = join("/external", createHash("sha1").update(url.href).digest("hex"));
    if (existsSync(file))
      return route.fulfill({
        body: readFileSync(file),
        contentType:
          { script: "text/javascript", stylesheet: "text/css" }[type as "script"] ?? "text/plain",
        headers: { "access-control-allow-origin": "*" },
      });
    missing.add(`${type} ${url.href}`);
    return route.abort();
  });

  // timers of the page have run, and in our run the maps have drawn what they were told
  const settle = async () => {
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let n = 0;
          const tick = () => (++n > 12 ? resolve() : setTimeout(tick, 50));
          tick();
        }),
    );
  };
  const drawn = async () => {
    const from = Date.now();
    await page
      .waitForFunction(() => (window as unknown as Page).__act?.ready?.() ?? true, null, {
        timeout: 25_000,
      })
      .catch(() =>
        log.push(`a map wasn't drawn after 25 s; still open: ${[...open].join(" ").slice(0, 250)}`),
      );
    log.push(`drawn after ${((Date.now() - from) / 1000).toFixed(1)} s`);
  };
  const look = () =>
    page.evaluate(() => {
      const act = (window as unknown as Page).__act;
      return {
        counts: act?.counts() ?? {},
        map: act?.instances.Map?.[0] ? act.state("Map", 0) : null,
        listeners: act?.listeners() ?? [],
        shown: act?.shown?.() ?? [],
        unknown: (window as unknown as Page).__rec?.unknown ?? {},
        title: document.title,
      };
    });
  const result: Record<string, unknown> = { id };
  try {
    await page.goto(origin + spec.path, { waitUntil: "load", timeout: 20_000 });
    await page
      .waitForFunction(() => (window as unknown as Page).__act?.instances.Map?.length, null, {
        timeout: 4000,
      })
      .catch(() => {});
    await settle();
    await drawn();
    const toTheMap = () =>
      page
        .locator(".gm-style >> visible=true")
        .first()
        // at once, also on a page that scrolls softly
        .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }), null, {
          timeout: 500,
        })
        .catch(() => {});
    const first = await look();
    Object.assign(result, {
      ...first,
      listeners: [...new Set(first.listeners.map(([c, , e]) => `${c}:${e}`))],
      errorsAtLoad: errors.length,
    });
    // where the first map is, if the page is longer than the window
    await toTheMap();
    await page.screenshot({ path: join("/out", `${id}.png`) });
    // (back, or the page's fixed header may lie over the button of the first step)
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));

    const steps: object[] = [];
    for (const s of spec.steps ?? []) {
      const before = errors.length;
      let why: string | undefined;
      const options = { timeout: 3000 };
      try {
        if (s.click) await page.locator(s.click).first().click(options);
        else if (s.fill)
          await page
            .locator(s.fill)
            .first()
            .fill(s.with ?? "", options);
        else if (s.select)
          await page
            .locator(s.select)
            .first()
            .selectOption(s.with ?? "", options);
        else if (s.key)
          await page
            .locator(s.on ?? "body")
            .first()
            .press(s.key, options);
        else if (s.fire)
          await page.evaluate(
            ([c, i, e]) => (window as unknown as Page).__act?.fire(c, i, e),
            s.fire,
          );
        await settle();
      } catch (error) {
        why = String(error).slice(0, 200);
      }
      const now = await look();
      steps.push({
        ...s,
        ok: !why,
        ...(why ? { why } : {}),
        errors: errors.slice(before),
        counts: now.counts,
        shown: now.shown,
      });
    }
    // then once each kind of listener that a visitor's mouse sets off. (Not zoom_changed and the
    // like: without a real change they leave the page in a state that never happens.)
    const MOUSE = /^(gmp-)?(click|dblclick|rightclick|contextmenu|mouseover|mouseout|closeclick)$/;
    const kinds = new Map(
      first.listeners
        .filter((l) => MOUSE.test(l[2]))
        .map((l) => [`${l[0]}:${l[2]}`, l])
        .reverse() as never,
    );
    const fired: object[] = [];
    for (const [kind, l] of kinds as Map<string, [string, number, string]>) {
      const before = errors.length;
      await page
        .evaluate(([c, i, e]) => {
          try {
            (window as unknown as Page).__act?.fire(c, i, e);
          } catch (error) {
            setTimeout(() => {
              throw error;
            });
          }
        }, l)
        .catch(() => {});
      await page.evaluate(() => new Promise((r) => setTimeout(r, 30)));
      const { shown } = await look();
      fired.push({
        kind,
        windows: (shown as Array<{ windows: string[] }>).flatMap((m) => m.windows),
        ...(errors.length > before ? { errors: errors.slice(before) } : {}),
      });
    }
    await settle();
    await drawn();
    const last = await look();
    Object.assign(result, {
      steps,
      fired,
      countsAfter: last.counts,
      shownAfter: last.shown,
      unknown: last.unknown,
    });
    if (process.env.LOOK) console.log(id, await page.evaluate(process.env.LOOK));
    await toTheMap();
    await page.screenshot({ path: join("/out", `${id}-used.png`) });
  } catch (error) {
    result.failed = String(error).slice(0, 300);
  }
  await context.close();
  Object.assign(result, {
    loaded,
    errors,
    log: [...new Set(log)],
    google: [...google],
    missing: [...missing],
    notFound: [...notFound],
  });
  writeFileSync(join("/out", `${id}.json`), JSON.stringify(result, null, 1));
  const n = (result.counts ?? {}) as Record<string, number>;
  console.log(
    `${id}: ${result.failed ?? `script ${loaded}x, ${JSON.stringify(n)}, unknown ${JSON.stringify(result.unknown)}, errors ${errors.length}${errors[0] ? ` (${errors[0].slice(0, 160)})` : ""}`}`,
  );
}

const queue = [...list];
await Promise.all(
  [1, 2].map(async () => {
    for (let id = queue.shift(); id; id = queue.shift())
      await open(id).catch((error) => console.log(`${id}: crashed: ${error}`));
  }),
);
await browser.close();
process.exit(0);
