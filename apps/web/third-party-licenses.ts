/**
 * The licences of the libraries in the web app's bundle, as `third-party-licenses.txt` next
 * to the page (linked from the settings and the legal notice). MIT, BSD and ISC want their
 * copyright notice and licence text in every copy, also a minified one, and the minifier
 * drops the libraries' comments: this file carries them instead.
 *
 * A package is in the file when a module of it is in the bundle, together with its runtime
 * dependencies: a library shipped prebuilt (maplibre-gl) has its own dependencies inlined.
 * The texts are the packages' LICENSE (and NOTICE) files, or the "License" section of the
 * README of a package without one. Texts a package doesn't ship as a file come from
 * third-party-licenses/<name>.txt: its licence when it ships none (from its repository), or a
 * notice only in a source comment, which the minifier drops. A package with no text at all
 * fails the build.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, parse, sep } from "node:path";
import type { Plugin } from "vite";

export const LICENSES_FILE = "third-party-licenses.txt";
/** Texts a package doesn't ship as a file, `<package name>.txt` ("/" in a scope as "__") */
const SUPPLIED = join(import.meta.dirname, "third-party-licenses");

export interface PackageLicense {
  name: string;
  version: string;
  /** the `license` field of its package.json (an SPDX expression) */
  license?: string;
  homepage?: string;
  /** its licence file(s) and NOTICE file, as they are */
  texts: string[];
}

interface PackageJson {
  name?: string;
  version?: string;
  license?: string | { type?: string };
  homepage?: string;
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
}

const LICENSE_FILE = /^(licen[cs]e|copying)([-._].*)?$/i;
const NOTICE_FILE = /^notice(\..*)?$/i;

function readJson(file: string): PackageJson | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PackageJson;
  } catch {
    return undefined;
  }
}

/**
 * The folder of the npm package a bundled module comes from, or none for the app's own code
 * (a workspace package or apps/web) and the bundler's helpers.
 */
export function packageDirOf(moduleId: string): string | undefined {
  // "\0…" are virtual modules (the bundler's helpers), "?…" a query on a file
  if (moduleId.startsWith("\0")) return undefined;
  const file = moduleId.split("?")[0] ?? moduleId;
  if (!file.split(sep).includes("node_modules")) return undefined;
  const { root } = parse(file);
  for (let dir = dirname(file); dir !== root; dir = dirname(dir)) {
    if (dir.endsWith(`${sep}node_modules`)) return undefined;
    const pkg = readJson(join(dir, "package.json"));
    // (a package.json without a name, e.g. dist/package.json with only "type", isn't the package)
    if (pkg?.name && pkg.version) return dir;
  }
  return undefined;
}

/** Where a package's dependency `name` is installed: Node's lookup, from that package's folder. */
function dependencyDir(fromDir: string, name: string): string | undefined {
  const { root } = parse(fromDir);
  for (let dir = fromDir; dir !== root; dir = dirname(dir)) {
    const candidate = dir.endsWith(`${sep}node_modules`)
      ? join(dir, name)
      : join(dir, "node_modules", name);
    if (readJson(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  return undefined;
}

/** The `license` field (an SPDX expression), none when it is missing (the text still says it). */
function licenseOf(pkg: PackageJson): string | undefined {
  return typeof pkg.license === "string" ? pkg.license : pkg.license?.type;
}

function homepageOf(pkg: PackageJson): string | undefined {
  const repo = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  const url = pkg.homepage ?? repo;
  return url
    ?.replace(/^git\+/, "")
    .replace(/^(git|ssh):\/\/(git@)?/, "https://")
    .replace(/\.git$/, "");
}

/**
 * The "License" section of a README (some packages, e.g. murmurhash-js, have their licence
 * only there): from its heading to the next heading of the same or a higher level.
 */
export function readmeLicense(readme: string): string | undefined {
  const lines = readme.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s+licen[cs]e\b/i.test(l));
  if (start < 0) return undefined;
  const level = /^#+/.exec(lines[start] ?? "")?.[0].length ?? 1;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => {
    const heading = /^(#+)\s/.exec(l);
    return heading !== null && (heading[1]?.length ?? 0) <= level;
  });
  const section = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return section ? `${lines[start]}\n\n${section}` : undefined;
}

function readPackage(dir: string): PackageLicense & { dependencies: string[] } {
  const pkg = readJson(join(dir, "package.json")) ?? {};
  const files = readdirSync(dir).sort();
  const read = (f: string) => readFileSync(join(dir, f), "utf8").trim();
  const license = licenseOf(pkg);
  const licenseTexts = files.filter((f) => LICENSE_FILE.test(f)).map(read);
  // REUSE (https://reuse.software): LICENSES/<SPDX id>.txt, of them the ones the package is under
  if (licenseTexts.length === 0 && files.includes("LICENSES")) {
    const texts = readdirSync(join(dir, "LICENSES")).sort();
    const ids: string[] = license?.match(/[\w.+-]+/g) ?? [];
    const own = texts.filter((f) => ids.includes(f.replace(/\.txt$/, "")));
    licenseTexts.push(...(own.length > 0 ? own : texts).map((f) => read(join("LICENSES", f))));
  }
  if (licenseTexts.length === 0) {
    const readme = files.find((f) => /^readme(\.md)?$/i.test(f));
    const section = readme ? readmeLicense(read(readme)) : undefined;
    if (section) licenseTexts.push(section);
  }
  const name = pkg.name ?? dir;
  const supplied = join(SUPPLIED, `${name.replace("/", "__")}.txt`);
  if (existsSync(supplied)) {
    licenseTexts.push(readFileSync(supplied, "utf8").trim());
  }
  if (licenseTexts.length === 0) {
    throw new MissingLicense(`${name} ${pkg.version ?? ""} (${dir})`);
  }
  return {
    name,
    version: pkg.version ?? "",
    ...(license ? { license } : {}),
    ...(homepageOf(pkg) ? { homepage: homepageOf(pkg) } : {}),
    texts: [...licenseTexts, ...files.filter((f) => NOTICE_FILE.test(f)).map(read)],
    // (type packages bring no code)
    dependencies: Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith("@types/")),
  };
}

class MissingLicense extends Error {}

/**
 * Code and data of other projects ported into the app's own source, which no package brings along:
 * the file (from apps/web), and its section. The texts are files, from apps/web.
 */
const PORTED: Array<{ file: string; section: Omit<PackageLicense, "texts">; texts: string[] }> = [
  {
    file: "src/search/plusCode.ts",
    section: {
      name: "open-location-code (ported to src/search/plusCode.ts)",
      version: "83986da",
      license: "Apache-2.0",
      homepage: "https://github.com/google/open-location-code",
    },
    texts: ["src/search/fixtures/plus-codes/NOTICE", "src/search/fixtures/plus-codes/LICENSE"],
  },
  {
    file: "../../packages/shared/src/place-kinds.json",
    section: {
      name: "@openstreetmap/id-tagging-schema (names of the kinds of place)",
      version: "7.4.0",
      license: "ISC",
      homepage: "https://github.com/openstreetmap/id-tagging-schema",
    },
    texts: ["../../packages/shared/src/place-kinds.LICENSE.md"],
  },
];

/** The packages behind the given bundled modules, with their runtime dependencies, by name. */
export function collectLicenses(moduleIds: Iterable<string>): PackageLicense[] {
  const queue: string[] = [];
  for (const id of moduleIds) {
    const dir = packageDirOf(id);
    if (dir) queue.push(realpathSync(dir));
  }
  const seen = new Map<string, PackageLicense>();
  /** folder → what the error names */
  const missing = new Map<string, string>();
  while (queue.length > 0) {
    const dir = queue.pop() as string;
    if (seen.has(dir) || missing.has(dir)) continue;
    let read: ReturnType<typeof readPackage>;
    try {
      read = readPackage(dir);
    } catch (e) {
      if (!(e instanceof MissingLicense)) throw e;
      missing.set(dir, e.message);
      continue;
    }
    const { dependencies, ...pkg } = read;
    seen.set(dir, pkg);
    for (const dep of dependencies) {
      const depDir = dependencyDir(dir, dep);
      if (depDir) queue.push(depDir);
    }
  }
  if (missing.size > 0) {
    throw new Error(
      `No licence text (no LICENSE file, no "License" section in the README) in:\n${[...missing.values()].join("\n")}\nAdd each one's licence from its repository as apps/web/third-party-licenses/<name>.txt`,
    );
  }
  const byName = new Map<string, PackageLicense>();
  for (const pkg of seen.values()) byName.set(`${pkg.name}@${pkg.version}`, pkg);
  const files = new Set([...moduleIds].map((id) => id.split("?")[0]));
  for (const { file, section, texts } of PORTED)
    if (files.has(join(import.meta.dirname, file)))
      byName.set(section.name, {
        ...section,
        texts: texts.map((t) => readFileSync(join(import.meta.dirname, t), "utf8").trim()),
      });
  return [...byName.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

const RULE = "-".repeat(80);

export function formatLicenses(packages: PackageLicense[]): string {
  const header = [
    "OpenWebMap web app: third-party software",
    "",
    "OpenWebMap is free software under the GNU Affero General Public License, version 3",
    "(https://github.com/JannikHerter/openwebmap). Its web app contains the following",
    "libraries, each under its own licence. Their copyright notices and licences follow.",
    "",
    ...packages.map((p) => `- ${p.name} ${p.version}${p.license ? `, ${p.license}` : ""}`),
  ].join("\n");
  const sections = packages.map((p) =>
    [
      RULE,
      `${p.name} ${p.version}`,
      ...(p.license ? [`Licence: ${p.license}`] : []),
      ...(p.homepage ? [p.homepage] : []),
      "",
      p.texts.join("\n\n"),
    ].join("\n"),
  );
  return `${[header, ...sections].join("\n\n")}\n`;
}

/** Writes the licences of the bundled libraries into the build (`third-party-licenses.txt`). */
export function thirdPartyLicenses(): Plugin {
  return {
    name: "owm-third-party-licenses",
    apply: "build",
    generateBundle(_options, bundle) {
      const ids = Object.values(bundle).flatMap((f) => (f.type === "chunk" ? f.moduleIds : []));
      this.emitFile({
        type: "asset",
        fileName: LICENSES_FILE,
        source: formatLicenses(collectLicenses(ids)),
      });
    },
  };
}
