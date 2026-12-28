// Turns census.ts's raw findings into the table to read: in how many projects is each member used, and how
// many projects have everything they call when the layer implements the N most used members?
//
//   node packages/compat/eval/census-report.ts <raw.json or a folder of them> <summary.json> <census.md>

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Result } from "./census.ts";
import type { Use } from "./infer.ts";

const [, , rawFile, summaryFile, mdFile] = process.argv;
if (!rawFile || !summaryFile || !mdFile) throw new Error("<raw.json> <summary.json> <census.md>");
const read = (file: string): Result[] => JSON.parse(readFileSync(file, "utf8"));
const results: Result[] = statSync(rawFile).isDirectory()
  ? readdirSync(rawFile)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .flatMap((f) => read(join(rawFile, f)))
  : read(rawFile);
const isMultiplier = (r: Result) => r.stratum.startsWith("multiplier");
const total = results.length;
const multipliers = results.filter(isMultiplier).length;

/** What the layer has to have, as one string; undefined for what isn't a requirement of its own. */
export function requirement(u: Use): string | undefined {
  if (u.name.startsWith("?")) return undefined;
  switch (u.kind) {
    case "new":
      return `new ${u.name}`;
    case "extends":
      return `extends ${u.name}`;
    case "member":
      // Reading a key of an object the project itself made for the API needs nothing from the layer.
      return /\(overridden\)$|(Options|Literal|Request)\.\w+$/.test(u.name) ? undefined : u.name;
    case "option":
      return `{${u.name}}`;
    case "event":
      return `on ${u.name}`;
    case "trigger":
      return `trigger ${u.name}`;
    case "mvc-property":
      return `.${u.name} (as a property)`;
    case "custom-read":
      return u.name.startsWith("google.maps.") ? `${u.name} (undocumented)` : `private? ${u.name}`;
    default:
      return undefined;
  }
}
/** Without it the project's code throws (or gets undefined); an unknown option or event is only silent. */
const isHard = (r: string) => !/^(\{|on |private)/.test(r);

interface Row {
  name: string;
  projects: number;
  multipliers: number;
  ordinary: number;
  ids: string[];
  /** Projects where only the name matched, without a type. */
  nameOnly: number;
  /** The same count when the map plugins a project ships are read too. */
  withPlugins?: number;
}
function table(pick: (u: Use) => string | undefined, of: (r: Result) => Use[]): Row[] {
  const rows = new Map<string, { ids: Set<string>; sure: Set<string> }>();
  for (const r of results)
    for (const u of of(r)) {
      const name = pick(u);
      if (name === undefined) continue;
      const row = rows.get(name) ?? { ids: new Set(), sure: new Set() };
      row.ids.add(r.id);
      if (u.how !== "name") row.sure.add(r.id);
      rows.set(name, row);
    }
  const multi = new Set(results.filter(isMultiplier).map((r) => r.id));
  return [...rows]
    .map(([name, { ids, sure }]) => ({
      name,
      projects: ids.size,
      multipliers: [...ids].filter((i) => multi.has(i)).length,
      ordinary: [...ids].filter((i) => !multi.has(i)).length,
      ids: [...ids].sort(),
      nameOnly: ids.size - sure.size,
    }))
    .sort((a, b) => b.projects - a.projects || (a.name < b.name ? -1 : 1));
}
const own = (r: Result) => r.uses.own;
const members = table(requirement, own);
const plugged = new Map(
  table(requirement, (r) => [...r.uses.own, ...r.uses.companion]).map((m) => [m.name, m.projects]),
);
for (const m of members) m.withPlugins = plugged.get(m.name);

// ---- the curve ------------------------------------------------------------------------------------
const needs = (uses: Use[], hard: boolean) =>
  new Set(
    uses
      .map(requirement)
      .filter((n): n is string => n !== undefined && !n.startsWith("private"))
      .filter((n) => !hard || isHard(n)),
  );
const STEPS = [10, 20, 30, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000, 1500];
function curve(hard: boolean, uses: (r: Result) => Use[], among: Result[] = results) {
  const counts = new Map<string, number>();
  const wanted = among.map((r) => needs(uses(r), hard));
  for (const w of wanted) for (const n of w) counts.set(n, (counts.get(n) ?? 0) + 1);
  const order = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([n]) => n);
  const rank = new Map(order.map((n, i) => [n, i + 1]));
  const last = wanted.map((w) => Math.max(0, ...[...w].map((n) => rank.get(n) ?? 0)));
  const share = wanted.map(
    (w) => (n: number) =>
      w.size ? [...w].filter((x) => (rank.get(x) ?? 0) <= n).length / w.size : 1,
  );
  const steps = [...STEPS.filter((s) => s < order.length), order.length];
  // The other way round: always finish the project that needs the fewest more members.
  const done = new Set<string>();
  const left = new Set(wanted);
  const greedy: { members: number; projects: number }[] = [];
  while (left.size) {
    const missing = (w: Set<string>) => [...w].filter((n) => !done.has(n)).length;
    const next = [...left].sort((a, b) => missing(a) - missing(b))[0] as Set<string>;
    left.delete(next);
    for (const n of next) done.add(n);
    greedy.push({ members: done.size, projects: greedy.length + 1 });
  }
  return {
    distinct: order.length,
    byUse: steps.map((n) => ({
      members: n,
      complete: last.filter((l) => l <= n).length,
      medianShare: share.map((s) => s(n)).sort((a, b) => a - b)[Math.floor(share.length / 2)] ?? 0,
    })),
    greedy,
  };
}
const withCompanions = (r: Result) => [...r.uses.own, ...r.uses.companion];
const ordinary = results.filter((r) => !isMultiplier(r));
const curves = {
  hardOwn: curve(true, own),
  allOwn: curve(false, own),
  hardOwnOrdinary: curve(true, own, ordinary),
  allOwnOrdinary: curve(false, own, ordinary),
  hardWithCompanions: curve(true, withCompanions),
};

// ---- questions of their own -------------------------------------------------------------------------
const uses = (r: Result, re: RegExp, kinds?: string[]) =>
  own(r).some((u) => (!kinds || kinds.includes(u.kind)) && re.test(u.name));
const library = (r: Result, name: string) => r.page.libraries.includes(name);
const QUESTIONS: [string, (r: Result) => boolean][] = [
  ["Street View", (r) => uses(r, /^StreetView|MapOptions\.streetView$|Map\.getStreetView/)],
  [
    "Map `styles` / StyledMapType",
    (r) => uses(r, /^(MapOptions\.styles|MapTypeStyle\.|StyledMapType)/),
  ],
  ["Styles: any feature/element rules", (r) => uses(r, /^MapTypeStyle\./)],
  [
    "Custom map types / tile overlays",
    (r) =>
      uses(
        r,
        /^(ImageMapType|MapType(Registry)?\b(?!Id|Control|Style))|^Map\.(mapTypes|overlayMapTypes)/,
      ),
  ],
  ["Ground overlay", (r) => uses(r, /^GroundOverlay/)],
  ["OverlayView (own overlays)", (r) => uses(r, /^OverlayView/, ["new", "extends"])],
  ["KML layer", (r) => uses(r, /^Kml/)],
  ["Data layer / GeoJSON", (r) => uses(r, /^(Data\b|Map\.data)/)],
  ["Fusion Tables (shut down 2019)", (r) => uses(r, /FusionTables/)],
  ["Drawing manager", (r) => uses(r, /^drawing\./) || library(r, "drawing")],
  ["Heatmap layer", (r) => uses(r, /^visualization\.Heatmap/)],
  ["Traffic/transit/bicycling layer", (r) => uses(r, /^(Traffic|Transit|Bicycling)Layer/)],
  ["Places: any", (r) => uses(r, /^places\./)],
  ["Places: Autocomplete widget", (r) => uses(r, /^places\.Autocomplete(\.|$)/)],
  ["Places: SearchBox", (r) => uses(r, /^places\.SearchBox/)],
  ["Places: PlacesService", (r) => uses(r, /^places\.PlacesService(\.|$)/)],
  ["Places: AutocompleteService", (r) => uses(r, /^places\.AutocompleteService(\.|$)/)],
  [
    "Places: new API (Place, PlaceAutocompleteElement)",
    (r) => uses(r, /^places\.(Place(\.|$)|PlaceAutocomplete|AutocompleteSuggestion)/),
  ],
  ["Geocoder", (r) => uses(r, /^Geocoder/)],
  ["Directions", (r) => uses(r, /^Directions/)],
  ["Distance matrix", (r) => uses(r, /^DistanceMatrix/)],
  ["Elevation", (r) => uses(r, /^(Elevation|LocationElevation|PathElevation)/)],
  ["Geometry library", (r) => uses(r, /^geometry\./)],
  ["Advanced markers", (r) => uses(r, /^marker\./) || r.elements.includes("gmp-advanced-marker")],
  [
    "`importLibrary`",
    (r) =>
      uses(r, /^importLibrary/) ||
      own(r).some((u) => u.kind === "library" && u.name.startsWith("importLibrary")),
  ],
  ["`mapId`", (r) => uses(r, /MapOptions\.mapId$/)],
  ["Custom elements (`<gmp-…>`)", (r) => r.elements.length > 0],
  ["Symbol icons (SymbolPath or an SVG path)", (r) => uses(r, /^(SymbolPath|Symbol\.)/)],
  ["Own map controls (`map.controls[…]`)", (r) => uses(r, /^(Map\.controls|ControlPosition)/)],
  [
    "MVC binding (`bindTo`, `MVCObject` subclasses, `*_changed`)",
    (r) => uses(r, /^MVCObject(\.(bindTo|notify|set|get|setValues|unbind)|$)/),
  ],
  [
    "Reads/writes API objects' state as plain properties (`marker.position`)",
    (r) => own(r).some((u) => u.kind === "mvc-property"),
  ],
  [
    "Puts own properties on API objects (`marker.id = …`)",
    (r) => own(r).some((u) => u.kind === "custom-write" || u.kind === "custom-option"),
  ],
  ["Reads a member the API doesn't document", (r) => own(r).some((u) => u.kind === "custom-read")],
  ["CSS or DOM of Google's (`.gm-style…`, `.pac-container`, …)", (r) => r.dom.length > 0],
  ["…of that `.gm-style-iw` (info window)", (r) => r.dom.some((d) => /gm-style-iw/.test(d))],
  ["…of that `.pac-…` (places suggestions)", (r) => r.dom.some((d) => /^\.?pac-/.test(d))],
  ["Icons or scripts from Google's hosts", (r) => r.hosted.length > 0],
];
const questions = QUESTIONS.map(([question, test]) => {
  const ids = results.filter(test).map((r) => r.id);
  return {
    question,
    projects: ids.length,
    multipliers: ids.filter((i) => results.find((r) => r.id === i && isMultiplier(r))).length,
    ids,
  };
});

// ---- the long tail: the members that keep a project from being complete -----------------------------
const TOP = 150;
const top = new Set(
  members
    .filter((m) => isHard(m.name))
    .slice(0, TOP)
    .map((m) => m.name),
);
const blocked = results
  .map((r) => ({
    id: r.id,
    missing: [...needs(own(r), true)].filter((n) => !top.has(n)).sort(),
  }))
  .filter((b) => b.missing.length);

const custom = table((u) => (u.kind === "custom-read" ? u.name : undefined), own);
const customWrites = table(
  (u) => (u.kind === "custom-write" || u.kind === "custom-option" ? u.name : undefined),
  own,
);
const overridden = table((u) => (u.name.endsWith("(overridden)") ? u.name : undefined), own);
const ambiguous = table((u) => (u.name.startsWith("?") ? u.name : undefined), own);
const count = (of: (r: Result) => string[]) => {
  const m = new Map<string, number>();
  for (const r of results) for (const x of new Set(of(r))) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};
const loads = count((r) => r.page.load);
const libraries = count((r) => r.page.libraries);
const dom = count((r) => r.dom);
const hosted = count((r) => r.hosted.map((h) => h.replace(/[^/]*$/, "")));
const parameters = count((r) => Object.keys(r.page.parameters));
const companions = results
  .filter((r) => r.files.companion.length || r.cdn.length || r.packages.length)
  .map((r) => ({
    id: r.id,
    files: r.files.companion,
    cdn: r.cdn,
    packages: r.packages,
    adds: [...needs(r.uses.companion, true)].filter((n) => !needs(own(r), true).has(n)).length,
  }));

writeFileSync(
  summaryFile,
  JSON.stringify(
    {
      total,
      multipliers,
      members,
      questions,
      curves,
      blocked,
      custom,
      customWrites,
      overridden,
      ambiguous,
      loads,
      parameters,
      libraries,
      dom,
      hosted,
      companions,
    },
    null,
    1,
  ),
);

// ---- to read ----------------------------------------------------------------------------------------
const cell = (s: string) => s.replaceAll("|", "\\|");
const rows = (list: Row[]) =>
  [
    "| Member | Projects | Multipliers | Ordinary | With shipped plugins | Only by name |",
    "|---|--:|--:|--:|--:|--:|",
    ...list.map(
      (m) =>
        `| \`${cell(m.name)}\` | ${m.projects} | ${m.multipliers} | ${m.ordinary} | ${m.withPlugins ?? ""} | ${m.nameOnly || ""} |`,
    ),
  ].join("\n");
const pairs = (list: [string, number][], head: string) =>
  [
    `| ${head} | Projects |`,
    "|---|--:|",
    ...list.map(([n, c]) => `| \`${cell(n)}\` | ${c} |`),
  ].join("\n");
const curveTable = (c: ReturnType<typeof curve>, of: number) =>
  [
    `${c.distinct} distinct members in all.`,
    "",
    "| The N most used members | Projects with everything | Median project has |",
    "|--:|--:|--:|",
    ...c.byUse.map(
      (s) => `| ${s.members} | ${s.complete} of ${of} | ${Math.round(s.medianShare * 100)} % |`,
    ),
    "",
    `Cheapest order instead (always finish the project that needs the fewest more): ${[
      0.25, 0.5, 0.75, 0.9, 1,
    ]
      .map((q) => {
        const g = c.greedy[Math.ceil(of * q) - 1];
        return g ? `${g.projects} projects need ${g.members}` : "";
      })
      .filter(Boolean)
      .join(", ")}.`,
  ].join("\n");
const group = (re: RegExp) => members.filter((m) => re.test(m.name));
const classes = table((u) => (u.kind === "new" || u.kind === "extends" ? u.name : undefined), own);
const md = `# What ${total} projects use of the Google Maps JavaScript API

Made by \`packages/compat/eval/census-report.ts\` from \`${rawFile.split("/").pop()}\`. ${total} projects:
${multipliers} multipliers (libraries, plugins), ${total - multipliers} ordinary sites and apps. Numbers are **projects, not calls**, in the
project's own readable code; map plugins it ships or loads are listed apart. "Only by name": the object's type
couldn't be found, only the member's name fits.

Notation: \`new Map\`, \`Map.setCenter\`, \`{MapOptions.zoom}\` = option key, \`on Marker:click\` = listener.

## The curve
### What throws when it is missing (constructors, methods, properties, constants)
${curveTable(curves.hardOwn, total)}

### With option keys and events too
${curveTable(curves.allOwn, total)}

### Ordinary sites only, what throws
${curveTable(curves.hardOwnOrdinary, ordinary.length)}

### Ordinary sites only, with option keys and events
${curveTable(curves.allOwnOrdinary, ordinary.length)}

### Including the map plugins the project ships itself, what throws
${curveTable(curves.hardWithCompanions, total)}

## Features
| Question | Projects | Multipliers | Ordinary |
|---|--:|--:|--:|
${questions.map((q) => `| ${q.question} | ${q.projects} | ${q.multipliers} | ${q.projects - q.multipliers} |`).join("\n")}

## Classes created or extended
${rows(classes)}

## The 100 most used members (without options and events)
${rows(members.filter((m) => isHard(m.name)).slice(0, 100))}

## The 80 most used option keys
${rows(group(/^\{/).slice(0, 80))}

## Events listened to
${rows(group(/^on /))}

## Events triggered by the project
${rows(group(/^trigger /))}

## What keeps projects from being complete with the ${TOP} most used members
${blocked
  .sort((a, b) => a.missing.length - b.missing.length)
  .map(
    (b) =>
      `- **${b.id}** (${b.missing.length}): ${b.missing
        .slice(0, 25)
        .map((m) => `\`${m}\``)
        .join(", ")}${b.missing.length > 25 ? " …" : ""}`,
  )
  .join("\n")}

## Traps
### API state read or written as plain properties
${rows(group(/\(as a property\)$/))}

### Members read that the API doesn't document (older, private or minified names, or the project's own)
${rows(custom)}

### Own properties put on API objects (they have to survive)
${rows(customWrites.slice(0, 40))}

### API methods the project overrides or implements
${rows(overridden)}

### CSS classes and DOM of Google's that projects rely on
${pairs(dom.slice(0, 60), "Selector or class")}

### Files on Google's hosts that projects load (icons, plugin images)
${pairs(hosted.slice(0, 40), "Folder")}

## Loading
${pairs(loads, "How")}

${pairs(parameters, "URL parameter")}

${pairs(libraries, "`libraries=`")}

## Map plugins and packages a project brings along
"Adds": members only the plugin calls, not the project itself.

| Project | Files | From a CDN | Packages | Adds |
|---|---|---|---|--:|
${companions.map((c) => `| ${c.id} | ${cell(c.files.slice(0, 6).join(", "))}${c.files.length > 6 ? " …" : ""} | ${cell(c.cdn.slice(0, 4).join(", "))} | ${cell(c.packages.join(", "))} | ${c.adds} |`).join("\n")}

## Members whose object couldn't be told (not in the curve)
${rows(ambiguous)}

## All other members
${rows(members.filter((m) => isHard(m.name)).slice(100))}

${rows(group(/^\{/).slice(80))}
`;
writeFileSync(mdFile, md);
console.log(`${total} projects, ${members.length} members`);
