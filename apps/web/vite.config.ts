/// <reference types="vitest/config" />
import { createReadStream, statSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { availableParallelism, freemem, totalmem } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";
import react from "@vitejs/plugin-react";
import { Features } from "lightningcss";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
import { REGION_CODES } from "../../packages/shared/src/region.ts";
import { checkoutEndpoint, devPort, previewPort } from "./dev-server.ts";
import { compactDictionaries, dictionaryLanguage } from "./dictionaries.ts";
import { engineWasm } from "./engine-plugin.ts";
import { firstMap } from "./first-plugin.ts";
import { maplibreBuildings } from "./maplibre-buildings.ts";
import { maplibreLabelDirection } from "./maplibre-label-direction.ts";
import { testWorkers } from "./scripts/test-workers.ts";
import { securityContact } from "./security-txt.ts";
import { isFollowing } from "./src/lib/languages.ts";
import { SPRITE_VERSION } from "./src/map/basemap/sprite-version.ts";
import { LICENSES_FILE, thirdPartyLicenses } from "./third-party-licenses.ts";

/**
 * Both pages need the chosen language and MapLibre. Run the small language module as
 * soon as it arrives to start its dictionary download. The entries import the very same
 * module, so it only runs once. Fetch the map at low priority while the app downloads.
 * Its imports stay dynamic so search can start while MapLibre is still on the way.
 *
 * The app's page only names MapLibre's files, under a `rel` browsers ignore, and
 * src/map/startup.ts starts them. Preloaded by the page, they share a slow line with the app
 * and the dictionary, whatever their priority: the search box waited for them too. The worker's
 * file comes first: if the map asks for it while it is still being preloaded, WebKitGTK
 * downloads it a second time.
 */
function parallelDownloads(): Plugin {
  return {
    name: "owm-parallel-downloads",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const tags: HtmlTagDescriptor[] = [];
        const app = ctx.path.endsWith("/index.html");
        for (const file of Object.keys(ctx.bundle ?? {})) {
          if (
            (file.startsWith("assets/language-") || (app && file.startsWith("assets/tiles-"))) &&
            file.endsWith(".js")
          )
            tags.push({
              tag: "script",
              attrs: { type: "module", async: true, crossorigin: true, src: `/${file}` },
              injectTo: "head",
            });
          if (file.startsWith("assets/maplibre-") && /\.m?js$/.test(file)) {
            const tag: HtmlTagDescriptor = {
              tag: "link",
              attrs: {
                rel: app ? "owm-modulepreload" : "modulepreload",
                href: `/${file}`,
                crossorigin: true,
                fetchpriority: "low",
              },
              injectTo: "head",
            };
            if (app && file.includes("-worker-")) tags.unshift(tag);
            else tags.push(tag);
          }
        }
        return tags;
      },
    },
  };
}

/**
 * Lists every bundle file in the page (`<script type="application/json" id="owm-app-files">`)
 * so the service worker, which caches the /assets/ files the page names, keeps the views that
 * load on first use too: the app then works offline even in a view not opened before. Also the
 * map style's sprite (public/map-sprites/<version>/), whose names don't change either.
 * Nothing is downloaded by browsers without the service worker.
 */
function listAppFiles(): Plugin {
  return {
    name: "owm-list-app-files",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        // only the app's page: the embed (embed.html) has no service worker
        if (!ctx.path.endsWith("/index.html")) return;
        const sprite = ["light", "dark"].flatMap((look) =>
          ["", "@2x"].flatMap((scale) =>
            ["json", "png"].map((ext) => `/map-sprites/${SPRITE_VERSION}/${look}${scale}.${ext}`),
          ),
        );
        // The dictionaries of the languages.ts FOLLOWING_LANGUAGES: listed apart, only the ones a
        // device uses are kept for offline use.
        const languages: Record<string, string> = {};
        for (const f of Object.values(ctx.bundle ?? {})) {
          const lang = f.type === "chunk" && dictionaryLanguage(f.facadeModuleId);
          if (lang && isFollowing(lang)) languages[lang] = `/${f.fileName}`;
        }
        const files = Object.values(ctx.bundle ?? {})
          // not the embed's own files (embed.html's entry and its stylesheet)
          .filter(
            (f) => f.fileName.startsWith("assets/") && !f.fileName.startsWith("assets/embed-"),
          )
          // off for everyone so far (src/place/drivingTimes.ts)
          .filter((f) => !/^assets\/(driving[.-]|route-.*\.wasm$)/.test(f.fileName))
          .map((f) => `/${f.fileName}`)
          .filter((file) => !Object.values(languages).includes(file))
          .concat(sprite)
          .sort();
        return [
          {
            tag: "script",
            attrs: { type: "application/json", id: "owm-language-files" },
            children: JSON.stringify(languages),
            injectTo: "body",
          },
          {
            tag: "script",
            attrs: { type: "application/json", id: "owm-app-files" },
            children: JSON.stringify(files),
            injectTo: "body",
          },
        ];
      },
    },
  };
}

/** The countries of the text for visitors without JavaScript (and search engines). */
function coveredCountries(): Plugin {
  const name = new Intl.DisplayNames("en", { type: "region" });
  const names = REGION_CODES.map((code) => name.of(code.toUpperCase()) ?? code);
  return {
    name: "owm-covered-countries",
    transformIndexHtml: (html) =>
      html.replace("<!--countries-->", new Intl.ListFormat("en").format(names)),
  };
}

/**
 * Lucide gives every part of an icon a random `key`, and random text hardly compresses. It only
 * tells React the parts of one icon apart, as a number does.
 */
function shortIconKeys(): Plugin {
  return {
    name: "owm-short-icon-keys",
    apply: "build",
    transform: {
      filter: { id: /[\\/]lucide-react[\\/].*[\\/]icons[\\/]/ },
      handler(code) {
        let part = 0;
        return { code: code.replace(/\bkey: "\w+"/g, () => `key: ${part++}`), map: null };
      },
    },
  };
}

/** Vite looks for extensionless HTML in the project root (dist in preview), skipping public/. */
function devLegalPages(): Plugin {
  return {
    name: "owm-dev-legal-pages",
    apply: "serve",
    configureServer({ middlewares }) {
      middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== "GET" && req.method !== "HEAD")) return next();
        const path = req.url.split("?")[0] ?? "";
        if (path === `/${LICENSES_FILE}`) {
          // Only the build knows which libraries made it into the bundle.
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end(
            `The web build generates the open-source licences. Run pnpm --filter @openwebmap/web build and open apps/web/dist/${LICENSES_FILE}.\n`,
          );
          return;
        }
        // Let Vite serve the file from this checkout, as Caddy does with try_files {path}.html.
        if (/^\/(?:impressum|datenschutz|(?:[a-z]{2}\/)?(?:legal-notice|privacy))$/.test(path))
          req.url = `${path}.html${req.url.slice(path.length)}`;
        next();
      });
    },
  };
}

/**
 * Development only: `OWM_TILES=<folder>` serves `/tiles/<file>` from that folder when the file
 * is there (and from the gateway otherwise), with range requests as PMTiles needs them. For
 * trying tiles built in a worktree of your own without replacing the shared data/tiles.
 * Likewise `/data/<file>` from its folder .engine (scripts/data/publish-packs.py).
 */
function localTiles(dir: string | undefined): Plugin {
  return {
    name: "owm-local-tiles",
    apply: "serve",
    configureServer(server) {
      if (!dir) return;
      // added before Vite's own middlewares, so before the proxy to the gateway
      server.middlewares.use((req, res, next) => {
        // The junction planner also has one directory of smaller files.
        const match = /^\/(tiles|data)\/([a-z][a-z0-9-]*\/)?([^/?]+)(?:\?|$)/.exec(req.url ?? "");
        if (!match?.[3] || (match[1] === "tiles" && (match[2] ?? "junctions/") !== "junctions/"))
          return next();
        const file = join(
          ...[dir, match[1] === "data" ? ".engine" : "", match[2] ?? ""],
          basename(decodeURIComponent(match[3])),
        );
        let size: number;
        try {
          const stat = statSync(file);
          if (!stat.isFile()) return next();
          size = stat.size;
        } catch {
          return next();
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        res.statusCode = range ? 206 : 200;
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Length", String(end - start + 1));
        if (range) res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
        createReadStream(file, { start, end }).pipe(res);
      });
    },
  };
}

const brotli = promisify(brotliCompress);

/** What the gateway would otherwise compress for every request (text of a kilobyte or more). */
const COMPRESSIBLE = /\.(?:js|mjs|css|html|svg|json|webmanifest|wasm)$/;

/**
 * Writes a Brotli copy (`<file>.br`, best quality) next to every text file of the build. The
 * gateway sends it to browsers that take Brotli (`precompressed br` in infra/caddy/Caddyfile)
 * instead of compressing the file again for each request: MapLibre goes out as 245 kB
 * instead of 297 kB (gzip). Written to disk only, not into the bundle: the page's file list
 * for the service worker must not name the copies.
 */
function precompress(): Plugin {
  return {
    name: "owm-precompress",
    apply: (_, env) => env.command === "build" && env.mode !== "e2e",
    // once the files are on disk (not for a build kept in memory, `write: false`)
    async writeBundle(options) {
      if (!options.dir) return;
      const files = (await readdir(options.dir, { recursive: true, withFileTypes: true }))
        .filter((f) => f.isFile() && COMPRESSIBLE.test(f.name))
        .map((f) => join(f.parentPath, f.name));
      await Promise.all(
        files.map(async (file) => {
          const raw = await readFile(file);
          if (raw.length < 1024) return;
          const br = await brotli(raw, {
            params: {
              [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
              [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
            },
          });
          await writeFile(`${file}.br`, br);
        }),
      );
    },
  };
}

// In development all backend requests go to the local gateway started with
// `pnpm infra:up` (see infra/docker-compose.yml). Override with OWM_GATEWAY, e.g.
// https://openwebmap.org (CI's e2e job): its Host header then names that site, not localhost.
const gateway = process.env.OWM_GATEWAY ?? "http://127.0.0.1:8080";
const toGateway = {
  target: gateway,
  changeOrigin: true,
  // A gateway on another machine may be production's: no OSM note, review or fuel price
  // complaint from a test that forgot to intercept it. Refused with a 404.
  ...(!/^https?:\/\/(127\.|localhost[:/]|\[::1\])/.test(`${gateway}/`) && {
    bypass: (req: { method?: string; url?: string }) => {
      const path = req.url?.split("?")[0] ?? "";
      if (req.method !== "POST" || !PUBLIC_WRITES.test(path)) return undefined;
      console.warn(`not sent to ${gateway}: POST ${path}`);
      return false;
    },
  }),
};
/** What the places service passes on to others: OSM notes, Mangrove reviews, fuel price complaints. */
const PUBLIC_WRITES = /^\/api\/places\/v1\/(notes|reviews|fuel\/complaints)$/;
// Public transport goes through the gateway too (it only lets the endpoints the app uses
// through). Set OWM_TRANSIT to talk to a MOTIS directly, e.g. http://127.0.0.1:8095, and
// OWM_TRANSIT_PLAN for plans (MOTIS has no street graph: plans from coordinates need the
// transit service, e.g. `pnpm dev:transit` on http://127.0.0.1:8096; default: the gateway).
const transit = process.env.OWM_TRANSIT;
const transitPlan = process.env.OWM_TRANSIT_PLAN;
// Optional: a places service of your own (e.g. `PLACES_PORT=8092 pnpm dev:places`) instead
// of the one behind the gateway, e.g. OWM_PLACES=http://127.0.0.1:8092
const places = process.env.OWM_PLACES;
// Optional: a geocoder of your own (e.g. one built from your branch on another port) for
// /api/search, e.g. OWM_GEOCODER=http://127.0.0.1:2399
const geocoder = process.env.OWM_GEOCODER;
// Optional: a traffic service of your own (the shared stack's may be an older build), e.g.
// `TRAFFIC_PORT=18090 TRAFFIC_TAR=off pnpm dev:traffic` and OWM_TRAFFIC=http://127.0.0.1:18090
const traffic = process.env.OWM_TRAFFIC;

// As many test workers as fit into the memory (scripts/test-workers.ts). Where that holds `vitest
// run`'s default, nothing changes. (Vitest ignores this setting in the root's config, and projects
// with different ones can't share a group: `pnpm test` runs this one after the others.)
const byMemory = testWorkers({ total: totalmem(), free: freemem(), platform: process.platform });
const workers =
  byMemory < availableParallelism() - 1
    ? { maxWorkers: byMemory, sequence: { groupOrder: 1 } }
    : {};

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  test: {
    ...workers,
    // The files of a worker share its process: scripts/vitest-setup.ts has each start from scratch
    isolate: false,
    injectCjsGlobals: false, // `require` and the like for each module of the app: 2 % of a run
    setupFiles: "./scripts/vitest-setup.ts",
    execArgv: ["--max-semi-space-size=8"], // less memory for young objects
    // evaluated for each file, not once per worker
    server: { deps: { inline: [/@testing-library/, /node_modules\/react(-dom)?\//] } },
    alias: {
      "vitest-environment-page": local("scripts/page-environment.ts"),
      // its CommonJS build brings a second copy of @testing-library/dom, with the first page
      "@testing-library/react": local(
        "node_modules/@testing-library/react/dist/@testing-library/react.esm.js",
      ),
      "@testing-library/dom": local(
        "node_modules/@testing-library/dom/dist/@testing-library/dom.esm.js",
      ),
    },
  },
  // Allow the tile worker to import the 3D geometry only on the tilted map.
  worker: { format: "es", plugins: () => [maplibreBuildings()] },
  plugins: [
    react(),
    engineWasm(),
    maplibreLabelDirection(),
    maplibreBuildings(),
    compactDictionaries(),
    shortIconKeys(),
    coveredCountries(),
    parallelDownloads(),
    listAppFiles(),
    firstMap(),
    thirdPartyLicenses(),
    securityContact(),
    precompress(),
    checkoutEndpoint(),
    devLegalPages(),
    localTiles(process.env.OWM_TILES),
  ],
  css: {
    lightningcss: {
      // Home and Work use :dir() on the first <bdi> of a saved address. The :lang()
      // fallback sees the page's Arabic language even when the address is in English.
      exclude: Features.DirSelector,
      // Excluding :dir() alone also skips other selector transforms. Keep the usual
      // es2022 handling of :lang() lists and rules grouped with :has().
      include: Features.LangSelectorList,
    },
  },
  server: {
    // one port per checkout (dev-server.ts); taken by another server: fail instead of moving on
    port: devPort,
    strictPort: true,
    // not "localhost", which is only ::1 on some machines: test:e2e reaches a dev server that
    // runs already from its own network over IPv4 (scripts/dev/own-network.sh). `preview` too.
    host: "127.0.0.1",
    proxy: {
      // before "/api" (the first matching prefix wins)
      ...(transitPlan || transit
        ? {
            // the transit service's own endpoints (infra/caddy/Caddyfile, @plan and @transitService)
            "^/api/transit/(v6/plan|v6/chances|v6/follow|v1/credits|v1/carparks|v1/tour-starts|v1/reach|v1/hikes)":
              {
                target: transitPlan ?? gateway,
                changeOrigin: true,
                ...(transitPlan
                  ? { rewrite: (path: string) => path.replace(/^\/api\/transit\//, "/api/") }
                  : {}),
              },
          }
        : {}),
      ...(transit
        ? {
            "/api/transit": {
              target: transit,
              rewrite: (path: string) => path.replace(/^\/api\/transit\//, "/api/"),
            },
          }
        : {}),
      ...(places
        ? {
            "/api/places": {
              target: places,
              rewrite: (path: string) => path.replace(/^\/api\/places/, ""),
            },
          }
        : {}),
      ...(geocoder
        ? {
            "/api/search": {
              target: geocoder,
              rewrite: (path: string) => path.replace(/^\/api\/search/, ""),
            },
          }
        : {}),
      ...(traffic
        ? {
            "/api/traffic": {
              target: traffic,
              rewrite: (path: string) => path.replace(/^\/api\/traffic/, ""),
            },
          }
        : {}),
      "/api": toGateway,
      "/tiles": toGateway,
      "/data": toGateway,
      "/map-assets": toGateway,
    },
  },
  // per checkout too; strictPort comes from `server`
  preview: {
    port: previewPort,
    // Like production, serve scripts without Vary: Origin. A module request sends Origin
    // but the service worker's fetch to fill the offline cache may not.
    cors: false,
  },
  // only default imports of JSON (the dictionaries): `JSON.parse("…")`, about 40 % smaller
  // gzipped than an object with a named export per key, and faster to parse
  json: { namedExports: false, stringify: true },
  build: {
    target: "es2022",
    // No public source maps (they'd double the download size of a deployment). Use
    // `vite build --sourcemap` locally when debugging a production build.
    sourcemap: false,
    rolldownOptions: {
      // the app, and the map other websites embed (src/embed/params.ts): a page of its own
      // that shares MapLibre and the style's code with the app but loads none of its UI
      input: {
        main: fileURLToPath(new URL("index.html", import.meta.url)),
        embed: fileURLToPath(new URL("embed.html", import.meta.url)),
      },
      output: {
        // The libraries change less often than the app: their own files stay cached across
        // releases, and they download in parallel with the app's code.
        codeSplitting: {
          groups: [
            // its JavaScript only: with its CSS in the group, the stylesheet import made the
            // app's first chunk depend on the library's (loaded later, see src/map/gl.ts)
            { name: "maplibre", test: /node_modules[\\/].*maplibre-gl[\\/].*\.m?js$/ },
            { name: "react", test: /node_modules[\\/].*[\\/](react|react-dom|scheduler)[\\/]/ },
            // The tiles module also runs in a short-lived worker. Keep the
            // polyfill (which needs document) in the page's language module.
            { name: "language", test: /src[\\/]lib[\\/]i18n\.ts$|modulepreload-polyfill/ },
            // (offline/ranges: offline/savedTiles needs it, in the embed too, without the shell)
            {
              name: "tiles",
              test: /src[\\/](map[\\/](pmtiles|startup)|lib[\\/]http|offline[\\/]ranges)\.ts$/,
            },
            // Group the static imports of App together. Otherwise every different set of
            // lazy views that shares a helper with App makes another file at startup.
            // The map and its helpers come first so the embed never pulls in the React UI.
            {
              name: "base",
              test: /src[\\/](map[\\/](style|gl|software)|embed[\\/]params)\.ts$|maplibre-gl[\\/]dist[\\/]maplibre-gl\.css$/,
            },
            { name: "shell", test: /src[\\/]App\.tsx$/ },
            // The area card, nearby results and traffic list load after the map. They share a
            // file with their helpers (outlines, opening hours, weather): ten small files
            // compress 5 kB worse. The air quality levels and the places along a route are in it
            // because whatever uses them (cards, directions, a map layer) comes with it or after.
            {
              name: "panels",
              test: /src[\\/](ui[\\/](AreaCard|CategoryPanel)\.tsx|traffic[\\/]TrafficPanel\.tsx|weather[\\/]air\.ts|directions[\\/]alongRoute\.ts)$/,
            },
            // the photo viewer with the ways to the next photos, which its 360° view asks for too
            { name: "street", test: /src[\\/]street[\\/](StreetViewer\.tsx|walk\.ts)$/ },
          ],
        },
      },
    },
  },
});
