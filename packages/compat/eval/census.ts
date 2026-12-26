// Which parts of the Google Maps JavaScript API do the projects of a corpus use?
//
//   node packages/compat/eval/census.ts --corpus <dir> --tools <dir> --out <census.json> [--only 03,17]
//
// <corpus>/projects.json lists the projects (id = folder name). <tools>/node_modules needs
// `typescript@5` (the repository's TypeScript 7 has no JavaScript compiler API), `@types/google.maps@3.58.1`
// (the last months before drawing, heatmaps and others left the types), and may have `@types/react` and
// the wrapper packages whose types are to be followed. Nothing of a project is ever run.
//
// Reads the projects as text: scripts, inline scripts of pages and server templates (extract.ts), then
// infers which objects are the API's (infer.ts). Counts projects, not calls.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { clientScript, isTemplate } from "./extract.ts";
import { analyse, type Certainty, type Kind, type Use } from "./infer.ts";

// biome-ignore lint/suspicious/noExplicitAny: see infer.ts
type Any = any;

export type Role = "own" | "demo" | "companion" | "skip";
interface Project {
  id: string;
  repo: string;
  stratum: string;
  /** Hand-checked corrections of roleOf(): regular expressions on the path. */
  scope?: Partial<Record<Role, string[]>>;
}

const { values: args } = parseArgs({
  options: {
    corpus: { type: "string" },
    tools: { type: "string" },
    out: { type: "string" },
    only: { type: "string" },
  },
});
if (!args.corpus || !args.tools || !args.out)
  throw new Error("--corpus, --tools and --out are needed (see the head of census.ts)");
const corpus = resolve(args.corpus);
const tools = resolve(args.tools);
const require = createRequire(join(tools, "package.json"));
const ts: Any = require("typescript");

const SCRIPT = /\.(m?js|cjs|jsx|tsx?|mts|cts|es6)$/i;
const TEXT = /\.(css|scss|sass|less|styl|coffee|json|py|rb|java|cs|go|xml|md)$/i;
const USES_API =
  /google\s*(\?\.|\.|\[\s*['"])\s*maps|gmp-|js-api-loader|google-maps|googlemaps|google_map/i;

function walk(dir: string, prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory())
      return /^(\.git|\.metadata|node_modules|bower_components|jspm_packages)$/.test(e.name)
        ? []
        : walk(dir, path);
    return e.isFile() ? [path] : [];
  });
}

const minified = (path: string, text: string): boolean =>
  /[.-]min\.\w+$|\.bundle\.js$|\.chunk\.js$/i.test(path) ||
  (SCRIPT.test(path) && text.length > 3000 && text.length / text.split("\n").length > 300);

const VENDOR =
  /(^|\/)(vendors?|third[-_]?party|3rd[-_]?party|plugins?|libs?|external|bower|packages\/[^/]+\/dist)\//i;
const KNOWN_LIBRARY =
  /(marker[-_]?cluster\w*|markerwithlabel\w*|infobox|info-?bubble|rich-?marker|gmaps?3?|jquery[.-][\w.-]*|oms|overlapping-?marker|geocomplete|google-?maps?-api|snazzy|maplace|acf[\w-]*)(\.\w+)*\.js$/i;

/**
 * A copy of somebody's library or a bundle that a project keeps next to its own scripts. Only asked for files
 * that don't name the API: read along with the project's code they lend it wrong types (Leaflet's and d3's
 * own `Map`, `Marker` and `Data`).
 */
function isLibraryCopy(path: string, text: string): boolean {
  const head = text.slice(0, 1500);
  return (
    /^\s*(?:;|["']use strict["'];?|\s)*\/\*!/.test(head) ||
    /@license|@preserve|\bcopyright\b|\blicensed under\b|\(function webpackUniversalModule|typeof define\s*===?\s*["']function["']/i.test(
      head,
    ) ||
    /__webpack_require__|webpackJsonp|webpackChunk|MODULE_NOT_FOUND/.test(text) ||
    /[.-][0-9a-f]{8,}(\.chunk)?\.js$/i.test(path) ||
    /(^|\/)(jquery|bootstrap|popper|leaflet|d3|moment|angular|react|vue|lodash|underscore|modernizr|swiper|slick|chart|three|select2|datatables)([.-][\w.-]*)?\.js$/i.test(
      path,
    ) ||
    text.length > 400_000
  );
}

function roleOf(project: Project, path: string, text: string): Role {
  for (const role of ["companion", "own", "demo", "skip"] as const)
    if (project.scope?.[role]?.some((r) => new RegExp(r).test(path))) return role;
  if (
    /(^|\/)(tests?|__tests__|specs?|e2e|cypress|__mocks__|typings|flow-typed|coverage)\//i.test(
      path,
    )
  )
    return "skip";
  if (/\.(test|spec|stories)\.\w+$|\.d\.ts$|\.map$/i.test(path)) return "skip";
  if (project.stratum.startsWith("multiplier")) {
    if (/(^|\/)(examples?|demos?|docs?|samples?|playground|storybook|website|site)\//i.test(path))
      return "demo";
    if (/^(demo|example|index)[\w-]*\.html?$/i.test(path)) return "demo";
    return minified(path, text) ? "companion" : "own";
  }
  if (minified(path, text)) return "companion";
  if (VENDOR.test(path) || (KNOWN_LIBRARY.test(path) && !/\.(vue|tsx|jsx)$/.test(path)))
    return "companion";
  return "own";
}

// ---- the TypeScript program ---------------------------------------------------------------------
const apiFile = join(tools, "node_modules/@types/google.maps/index.d.ts");
const AMBIENT = `
declare const __google: typeof google;
declare const __S: any;
interface Window { google: typeof google; [key: string]: any }
declare const jQuery: any; declare const $: any; declare const _: any; declare const angular: any;
`;
const cached = new Map<string, Any>();
const compilerOptions: Any = {
  allowJs: true,
  checkJs: false,
  noEmit: true,
  noImplicitAny: true,
  strictNullChecks: false,
  jsx: ts.JsxEmit.Preserve,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: [],
  skipLibCheck: true,
  maxNodeModuleJsDepth: 0,
  baseUrl: undefined,
};

function programOf(sources: Map<string, string>): Any {
  const real = (name: string) => (name.startsWith("/node_modules/") ? join(tools, name) : name);
  const virtual = (name: string) =>
    name === "/ambient.d.ts" ? AMBIENT : (sources.get(name) ?? undefined);
  const allowed = (name: string) => name.startsWith("/node_modules/") || name.startsWith(tools);
  const directories = new Set<string>();
  for (const name of sources.keys())
    for (let d = dirname(name); !directories.has(d); d = dirname(d)) directories.add(d);
  const host: Any = {
    fileExists: (name: string) =>
      virtual(name) !== undefined || (allowed(name) && existsSync(real(name))),
    readFile: (name: string) =>
      virtual(name) ?? (allowed(name) ? readFileSync(real(name), "utf8") : undefined),
    directoryExists: (name: string) =>
      directories.has(name) || (allowed(`${name}/`) && existsSync(real(name))),
    getDirectories: () => [],
    getSourceFile(name: string, options: Any) {
      const own = virtual(name);
      if (own !== undefined) return ts.createSourceFile(name, own, options, true);
      if (!allowed(name) || !existsSync(real(name))) return undefined;
      let file = cached.get(name);
      if (!file) {
        file = ts.createSourceFile(name, readFileSync(real(name), "utf8"), options, true);
        cached.set(name, file);
      }
      return file;
    },
    getDefaultLibFileName: () => join(tools, "node_modules/typescript/lib/lib.es2022.d.ts"),
    getDefaultLibLocation: () => join(tools, "node_modules/typescript/lib"),
    writeFile() {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (n: string) => n,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    realpath: (n: string) => n,
  };
  return ts.createProgram([apiFile, "/ambient.d.ts", ...sources.keys()], compilerOptions, host);
}

// ---- things that aren't calls: how the API is loaded, its CSS classes, its icons ------------------
export interface Page {
  load: string[];
  parameters: Record<string, string>;
  libraries: string[];
}
function loading(text: string, path: string): Page {
  const load = new Set<string>();
  const parameters: Record<string, string> = {};
  const libraries = new Set<string>();
  for (const m of text.matchAll(/maps\.google(?:apis)?\.com\/maps\/api\/js([^"'`\s<>)]*)/g)) {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 160), m.index);
    load.add(/<script\b[^>]*src\s*=\s*\\?["']?[^"'>]*$/i.test(before) ? "static-tag" : "dynamic");
    for (const p of (m[1] ?? "").replaceAll("&amp;", "&").replace(/^\?/, "").split("&")) {
      const [key = "", value = ""] = p.split("=");
      if (!/^[a-z_]+$/.test(key)) continue;
      // Never the value of a key, a client id or a signature.
      parameters[key] =
        /^(v|language|region|sensor|loading|callback|libraries|signed_in|async|defer)$/.test(key)
          ? decodeURIComponentSafe(value)
          : "(set)";
      if (key === "libraries")
        for (const l of decodeURIComponentSafe(value).split(/[,+\s]+/))
          if (/^\w+$/.test(l)) libraries.add(l);
      if (key === "callback") load.add("callback");
    }
  }
  if (/js-api-loader/.test(text) && SCRIPT.test(path)) load.add("loader:@googlemaps/js-api-loader");
  if (/google\.load\(\s*["']maps/.test(text)) load.add("loader:google.load");
  for (const m of text.matchAll(/libraries\s*[:=]\s*\{?\s*\[([^\]]*)\]/g))
    for (const l of (m[1] ?? "").matchAll(/["'](\w+)["']/g)) libraries.add(l[1] as string);
  return { load: [...load], parameters, libraries: [...libraries] };
}
function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
const DOM = [
  /\.gm-[a-z][\w-]*/g,
  /\bgm-(?:style|ui|svpc|fullscreen|bundled|control)[\w-]*/g,
  /\bgmnoprint\b|\bgmnoscreen\b/g,
  /\bpac-(?:container|item|icon|matched|logo)[\w-]*/g,
  /img\[src[*^$]?=["'][^"']*(?:gstatic|googleapis|google\.com)[^"']*["']\]/g,
  /a\[href[*^]=["'][^"']*maps\.google[^"']*["']\]/g,
];
const HOSTED =
  /(?:https?:)?\/\/(?:maps\.gstatic\.com|maps\.google\.com\/mapfiles|www\.google\.com\/(?:intl\/\w+\/)?mapfiles|chart\.apis\.google\.com|chart\.googleapis\.com|(?:www\.)?google-?maps?-?(?:utility-library|api|samples)[\w.-]*|developers\.google\.com\/maps(?=[^"'`\s)<>&?]*(?:\.(?:js|png|gif|svg)\b|\/images\/|markerclusterer\/m))|raw\.githubusercontent\.com\/googlemaps)[^"'`\s)<>&?]*/g;
const ELEMENTS = /<(gmp-[a-z-]+|gmpx-[a-z-]+)/g;

/** Cheap look before the patterns above are tried on a file. */
const WORTH_READING =
  /google|gm-|gmno|gmp|pac-|gmap|cluster|vis\.gl|agm|marker|infobox|geocomplete|oms/i;

interface Result {
  id: string;
  repo: string;
  stratum: string;
  files: Record<Role, string[]>;
  uses: Record<"own" | "demo" | "companion", Use[]>;
  page: Page;
  dom: string[];
  hosted: string[];
  elements: string[];
  packages: string[];
  cdn: string[];
}
const PACKAGES =
  /(?:from\s+|require\(\s*|import\(?\s*)["']((?:@[\w-]+\/)?[\w.-]*(?:google|gmap|marker-?cluster|vis\.gl|agm|overlapping-marker)[\w.-]*(?:\/[\w.-]+)?)["']/gi;
const CDN =
  /<script\b[^>]*src\s*=\s*["']([^"']*(?:marker-?cluster|markerwithlabel|gmaps?\d?|infobox|richmarker|geocomplete|oms|jquery\.ui\.map|maplace|markerclustererplus)[^"']*\.js)/gi;

function census(project: Project): Result {
  const root = join(corpus, project.id);
  const result: Result = {
    id: project.id,
    repo: project.repo,
    stratum: project.stratum,
    files: { own: [], demo: [], companion: [], skip: [] },
    uses: { own: [], demo: [], companion: [] },
    page: { load: [], parameters: {}, libraries: [] },
    dom: [],
    hosted: [],
    elements: [],
    packages: [],
    cdn: [],
  };
  const load = new Set<string>();
  const libraries = new Set<string>();
  const sets = {
    dom: new Set<string>(),
    hosted: new Set<string>(),
    elements: new Set<string>(),
    packages: new Set<string>(),
    cdn: new Set<string>(),
  };
  const texts: { path: string; text: string; role: Role; lang: string }[] = [];
  for (const path of walk(root).sort()) {
    const template = isTemplate(path);
    if (!SCRIPT.test(path) && !template && !TEXT.test(path)) continue;
    const full = join(root, path);
    if (statSync(full).size > 4_000_000) continue;
    const raw = readFileSync(full, "utf8");
    const role = roleOf(project, path, raw);
    if (role === "skip") continue;
    if (role !== "companion" && !/\.(md|json|xml)$/i.test(path) && WORTH_READING.test(raw)) {
      const page = loading(raw, path);
      for (const l of page.load) load.add(l);
      for (const l of page.libraries) libraries.add(l);
      Object.assign(result.page.parameters, page.parameters);
      if (role === "own" || project.stratum.startsWith("ordinary")) {
        for (const r of DOM) for (const m of raw.matchAll(r)) sets.dom.add(m[0].replace(/^\./, ""));
        for (const m of raw.matchAll(HOSTED)) sets.hosted.add(m[0].replace(/^https?:/, ""));
        for (const m of raw.matchAll(ELEMENTS)) sets.elements.add(m[1] as string);
        for (const m of raw.matchAll(PACKAGES)) sets.packages.add(m[1] as string);
        for (const m of raw.matchAll(CDN)) sets.cdn.add(m[1] as string);
      }
    }
    if (template) {
      const script = clientScript(path, raw);
      if (script.text.trim()) texts.push({ path, text: script.text, role, lang: script.lang });
    } else if (SCRIPT.test(path))
      texts.push({ path, text: raw, role, lang: extname(path).slice(1).toLowerCase() });
  }
  // Built copies only count when there is no source to read.
  const built = /(^|\/)(dist|build|out|public\/build|lib|umd|esm|cjs|es)\//;
  const readable = texts.some(
    (t) => t.role === "own" && !built.test(t.path) && USES_API.test(t.text),
  );
  for (const t of texts)
    if (
      t.role === "own" &&
      project.stratum.startsWith("multiplier") &&
      readable &&
      built.test(t.path) &&
      !project.scope?.own
    )
      t.role = "skip";
  // Editors and syntax highlighters that merely know the words aren't map plugins; those are small.
  for (const t of texts)
    if (t.role === "companion" && (t.text.length > 150_000 || !/google\W{1,6}maps/.test(t.text)))
      t.role = "skip";
  const apiTexts = texts.filter((t) => t.role !== "skip" && USES_API.test(t.text));
  for (const t of apiTexts) result.files[t.role].push(t.path);
  // Each role is a program of its own, so names in a demo don't lend their types to the library.
  for (const role of ["own", "demo", "companion"] as const) {
    if (!result.files[role].length) continue;
    // A library spreads its map over files that needn't name the API: they are read along with it. In an
    // ordinary site such files (jQuery, charts, the menu) only bring wrong types in.
    const isLibrary = project.stratum.startsWith("multiplier");
    const wanted = texts.filter(
      (t) =>
        (t.role === role &&
          (USES_API.test(t.text) ||
            (role === "own" && isLibrary && !isLibraryCopy(t.path, t.text)))) ||
        (role === "demo" && t.role === "own" && USES_API.test(t.text)),
    );
    // The files that name the API first; the others as long as the program stays small.
    wanted.sort((a, b) => Number(USES_API.test(b.text)) - Number(USES_API.test(a.text)));
    const sources = new Map<string, string>();
    const shown = new Map<string, string>();
    let size = 0;
    for (const t of wanted) {
      if (t.text.length > 1_500_000) continue;
      size += t.text.length;
      if (size > 3_000_000 && !USES_API.test(t.text)) break;
      const suffix = isTemplate(t.path) ? `.inline.${t.lang === "js" ? "js" : t.lang}` : "";
      const name = `/p/${t.path}${suffix}`.replace(/\.(es6|cjs|mjs)$/i, ".js");
      // `declare var google: any` would hide the API's types.
      const text = t.text.replace(
        /^([ \t]*)(export\s+)?declare\s+(var|let|const)\s+google\b[^\n;]*;?/gm,
        (all) => " ".repeat(all.length),
      );
      sources.set(name, text);
      shown.set(name, t.path);
    }
    const program = programOf(sources);
    const files = [...sources.keys()]
      .map((name) => ({ file: program.getSourceFile(name), name: shown.get(name) as string }))
      .filter((f) => f.file);
    const roles = new Map(wanted.map((t) => [t.path, t.role]));
    result.uses[role] = analyse(ts, program, files, apiFile, (name) => roles.get(name) === role);
  }
  result.page.load = [...load].sort();
  result.page.libraries = [...libraries].sort();
  for (const [key, set] of Object.entries(sets)) result[key as keyof typeof sets] = [...set].sort();
  return result;
}

const all: Project[] = JSON.parse(readFileSync(join(corpus, "projects.json"), "utf8"));
const only = args.only?.split(",");
const results: Result[] = [];
for (const p of all) {
  if (only && !only.some((o) => p.id.startsWith(o))) continue;
  const t = performance.now();
  try {
    const r = census(p);
    results.push(r);
    const names = new Set(r.uses.own.map((u) => `${u.kind}:${u.name}`));
    const by = (h: Certainty) => r.uses.own.filter((u) => u.how === h).length;
    console.log(
      `${p.id}: ${r.files.own.length} files, ${names.size} members, places typed ${by("typed")} flow ${by("flow")} name ${by("name")}, ${Math.round(performance.now() - t)} ms`,
    );
  } catch (e) {
    console.log(`${p.id}: FAILED ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`);
  }
}
writeFileSync(args.out, JSON.stringify(results, null, 1));

export type { Kind, Result };
