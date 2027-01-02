import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { appFiles, pageFiles, webMetrics } from "./size-metrics.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A build in the shape of Vite's: pages, assets/, and Brotli copies of the larger files. */
function dist(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "owm-size-"));
  dirs.push(dir);
  mkdirSync(join(dir, "assets"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

const page = `<!doctype html><html><head>
<link rel="icon" href="/icon.svg" />
<link rel="manifest" href="/manifest.webmanifest" />
<script type="module" crossorigin src="/assets/main-A.js"></script>
<link rel="modulepreload" crossorigin href="/assets/react-B.js">
<link rel="stylesheet" crossorigin href="/assets/main-C.css">
<link rel="owm-modulepreload" href="/assets/maplibre-D.js" crossorigin fetchpriority="low">
<link rel="owm-modulepreload" href="/assets/maplibre-worker-G.js" crossorigin fetchpriority="low">
</head><body>
<script type="application/json" id="owm-app-files">["/assets/main-A.js","/assets/main-C.css","/assets/Lazy-F.js","/map-sprites/1/light.png"]</script>
</body></html>`;

it("counts what a page loads: its scripts, preloads, stylesheets and their static imports", () => {
  const dir = dist({
    "index.html": page,
    "assets/main-A.js": `import"./polyfill-P.js";import{a as e}from"./react-B.js";const v=()=>import("./Lazy-F.js");`,
    "assets/react-B.js": "export const a=1;",
    "assets/main-C.css": "body{}",
    // a chunk the page doesn't name: followed from MapLibre's static import
    "assets/maplibre-D.js": `import{x}from"./shared-E.js";`,
    "assets/maplibre-worker-G.js": "",
    "assets/shared-E.js": "export const x=1;",
    "assets/polyfill-P.js": "",
    "assets/Lazy-F.js": "export default 1;",
  });
  expect(pageFiles(dir, "index.html")).toEqual([
    "assets/main-A.js",
    "assets/main-C.css",
    "assets/maplibre-D.js",
    "assets/maplibre-worker-G.js",
    "assets/polyfill-P.js",
    "assets/react-B.js",
    "assets/shared-E.js",
  ]);
  expect(appFiles(dir)).toEqual([
    "assets/main-A.js",
    "assets/main-C.css",
    "assets/Lazy-F.js",
    "map-sprites/1/light.png",
  ]);
});

it("takes the Brotli copy's size where the build wrote one", () => {
  const big = `export const s="${"a".repeat(5000)}";`;
  const dir = dist({
    "index.html": page
      .replace(/<link rel="((owm-)?modulepreload|stylesheet)".*\n/g, "")
      .replace(/\["[^\]]*\]/, '["/assets/main-A.js","/assets/small-S.js"]'),
    "embed.html": `<script type="module" src="/assets/small-S.js"></script>`,
    "assets/main-A.js": big,
    "assets/main-A.js.br": "12345",
    "index.html.br": "1234567",
    // too small for a copy: compressed here
    "assets/small-S.js": "export const s=1;",
  });
  expect(webMetrics(dir)).toEqual({
    "web.initial.page": 7,
    "web.initial.js": 5,
    "web.initial.css": 0,
    "web.initial.files": 1,
    "web.app.total": 5 + 21,
    "web.core": 0,
    "web.plan": 0,
    "web.nav": 0,
    "web.routes": 0,
    "web.embed.initial": 21,
  });
});

it("measures the same for the same build with other hashes in its file names", () => {
  const build = (js: string, css: string, lazy: string) => {
    const files = [`/assets/main-${js}.js`, `/assets/main-${css}.css`, `/assets/Lazy-${lazy}.js`];
    return webMetrics(
      dist({
        "index.html": `<script type="module" src="${files[0]}"></script>
<script type="application/json" id="owm-app-files">${JSON.stringify(files.sort())}</script>`,
        "embed.html": "",
        [`assets/main-${js}.js`]: `const v=()=>import("./Lazy-${lazy}.js");`,
        [`assets/main-${css}.css`]: "body{}",
        [`assets/Lazy-${lazy}.js`]: "export default 1;",
      }),
    );
  };
  // the second sorts main's stylesheet before its script
  expect(build("aaaaaaaa", "bbbbbbbb", "cccccccc")).toEqual(
    build("fZe_qIwK", "-r1NdO_x", "B3WKA0D9"),
  );
});
