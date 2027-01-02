/**
 * The web app's sizes and the map style's counts for the performance budgets
 * (scripts/ci/perf-budgets.ts): numbers that don't depend on time, so the same commit
 * measures the same on every machine. Reads a production build (`vite build`).
 *
 * Bytes are Brotli at the build's own quality (vite.config.ts `precompress`): what the
 * gateway sends, but for the hashes in file names (`fixedHashes`).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";
import { BASEMAP_SOURCE, buildStyle, type StyleOptions } from "../src/map/style.ts";
import { fillShieldTemplate, shieldTemplate, withLocalShields } from "./native-shields.ts";

export type Metrics = Record<string, number>;

const TEXT = /\.(?:js|mjs|css|html|svg|json|webmanifest|wasm)$/;

/**
 * Gives the names of the build's files (`main-fZe_qIwK.js`) in a text a hash made from the name
 * alone. The real ones change with nearly every build, and the page, which lists all files,
 * compresses to up to 300 bytes more or less with others: a budget would fail by chance. That
 * list is sorted again: its order depends on the hashes too (`a-X.css` and `a-Y.js`).
 */
function fixedHashes(dist: string): (text: string) => string {
  const names = new Map<string, string>();
  for (const file of readdirSync(join(dist, "assets"))) {
    const [, name, ext] = /^(.+)-[\w-]{8}(\.(?:js|css))$/.exec(file) ?? [];
    if (!name) continue;
    const hash = createHash("sha256").update(`${name}${ext}`).digest("base64url").slice(0, 8);
    names.set(file, `${name}-${hash}${ext}`);
  }
  return (text) =>
    text
      .replace(/[\w.-]+\.(?:js|css)\b/g, (file) => names.get(file) ?? file)
      .replace(/\["\/assets\/[^\]]*\]/g, (list) => JSON.stringify(JSON.parse(list).sort()));
}

/**
 * What the gateway sends for one file of the build: its Brotli copy (written by the build for
 * text files of 1 kB or more), the file compressed the same way, or the file itself. A file
 * that names others is compressed again with `fixedHashes`.
 */
function sentBytes(
  dist: string,
  file: string,
  cache: Map<string, number>,
  fix: (text: string) => string,
): number {
  let size = cache.get(file);
  if (size === undefined) {
    const raw = readFileSync(join(dist, file));
    const text = TEXT.test(file) ? raw.toString() : "";
    const fixed = fix(text);
    if (fixed !== text) size = compressed(Buffer.from(fixed), file);
    else if (existsSync(join(dist, `${file}.br`))) size = statSync(join(dist, `${file}.br`)).size;
    else size = compressed(raw, file);
    cache.set(file, size);
  }
  return size;
}

function compressed(raw: Buffer, file: string): number {
  if (!TEXT.test(file)) return raw.length;
  return brotliCompressSync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  }).length;
}

/** `/assets/x.js` → `assets/x.js`; other sites' URLs → undefined. */
const local = (url: string) => (url.startsWith("/") ? url.slice(1) : undefined);

/**
 * The JS and CSS files a page of the build loads on its own: its scripts, module preloads
 * and stylesheets, and what those scripts import statically (Vite lists those in the page,
 * the map's files are added by vite.config.ts, in the app's page under a `rel` of their own that
 * src/map/startup.ts turns into a preload; followed here as well so none goes uncounted).
 * Not the views loaded on first use (`import()`).
 */
export function pageFiles(dist: string, page: string): string[] {
  const html = readFileSync(join(dist, page), "utf8");
  const files = new Set<string>();
  const add = (file: string | undefined) => {
    if (!file || files.has(file) || !/\.(?:m?js|css)$/.test(file)) return;
    files.add(file);
    if (file.endsWith(".css")) return;
    const code = readFileSync(join(dist, file), "utf8");
    const dir = file.slice(0, file.lastIndexOf("/") + 1);
    // `import"./x.js"`, `import{a}from"./x.js"`, `export{a}from"./x.js"`; not `import("./x.js")`
    for (const m of code.matchAll(/\b(?:import|from)\s*"\.\/([^"]+)"/g)) add(`${dir}${m[1]}`);
  };
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
    const text = tag[0];
    if (/\btype="application\/json"/.test(text)) continue;
    const rel = /\brel="([^"]+)"/.exec(text)?.[1];
    if (text.startsWith("<link") && !/^(?:(?:owm-)?modulepreload|stylesheet)$/.test(rel ?? ""))
      continue;
    const url = /\b(?:src|href)="([^"]+)"/.exec(text)?.[1];
    add(url && local(url));
  }
  return [...files].sort();
}

/** The files the service worker keeps after the first visit (vite.config.ts `listAppFiles`). */
export function appFiles(dist: string): string[] {
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const json = /<script type="application\/json" id="owm-app-files">([^<]*)<\/script>/.exec(html);
  if (!json?.[1]) throw new Error(`no owm-app-files list in ${dist}/index.html`);
  return (JSON.parse(json[1]) as string[]).map((url) => local(url) ?? url);
}

export function webMetrics(dist: string): Metrics {
  const cache = new Map<string, number>();
  const fix = fixedHashes(dist);
  const sum = (files: string[]) => files.reduce((n, f) => n + sentBytes(dist, f, cache, fix), 0);
  const initial = pageFiles(dist, "index.html");
  return {
    "web.initial.page": sentBytes(dist, "index.html", cache, fix),
    "web.initial.js": sum(initial.filter((f) => !f.endsWith(".css"))),
    "web.initial.css": sum(initial.filter((f) => f.endsWith(".css"))),
    "web.initial.files": initial.length,
    "web.app.total": sum(appFiles(dist)),
    "web.core": sum(appFiles(dist).filter((f) => /\/core-[^/]*\.wasm$/.test(f))),
    "web.plan": sum(appFiles(dist).filter((f) => /\/plan-[^/]*\.wasm$/.test(f))),
    "web.nav": sum(appFiles(dist).filter((f) => /\/nav-[^/]*\.wasm$/.test(f))),
    // (off for everyone: the service worker doesn't keep it)
    "web.routes": sum(
      readdirSync(join(dist, "assets"))
        .filter((f) => /^route-.*\.wasm$/.test(f))
        .map((f) => `assets/${f}`),
    ),
    "web.embed.initial": sum(pageFiles(dist, "embed.html")),
  };
}

export function styleMetrics(): Metrics {
  const light: StyleOptions = {
    dark: false,
    base: "map",
    terrain: false,
    tilted: false,
    origin: "https://owm.test",
    // not the machine's language
    lang: "en",
  };
  // as many countries as the app fills in at once (other sets of four are up to ~11 % more)
  const local = fillShieldTemplate(
    shieldTemplate(BASEMAP_SOURCE, (value) => value),
    ["de", "fr", "be", "ch"],
  );
  const all = { ...light, hiking: true, cycling: true, indoor: true, transit: true };
  return {
    "map.style.bytes": JSON.stringify(buildStyle(light)).length,
    "map.style.android.bytes": JSON.stringify(withLocalShields(buildStyle(light), local)).length,
    "map.style.layers": buildStyle(light).layers.length,
    "map.style.layers.all": buildStyle(all).layers.length,
  };
}
