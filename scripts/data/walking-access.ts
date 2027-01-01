/** Pedestrian exceptions for the routing extract only. See docs/data-sources/walking-access.md. */
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { countryAt } from "../../packages/shared/src/countries.ts";

type Lines = AsyncIterable<string> | Iterable<string>;
type Tags = Map<string, string>;

// Osmium OPL escapes separators in keys and values as %hex% Unicode code points.
// Split before decoding and keep the original line for the change file.
const field = (fields: string[], key: string) =>
  fields.find((f) => f.startsWith(key))?.slice(1) ?? "";
const decode = (s: string) =>
  s.replace(/%([0-9a-f]+)%/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)));

function tags(fields: string[]): Tags {
  const raw = field(fields, "T");
  return new Map(
    raw ? raw.split(",").map((pair) => pair.split("=").map(decode) as [string, string]) : [],
  );
}

function excluded(t: Tags, node: boolean) {
  for (const [key, value] of t) {
    // Never replace a way's own foot rule. A crossing can allow walking.
    if (node && key === "foot" && (value === "yes" || value === "designated")) continue;
    if (
      /^(foot$|foot:|access:|pedestrian$|oneway:foot$|hiking:conditional$|wheelchair:conditional$)/.test(
        key,
      )
    )
      return true;
    // Dedicated cycleways, bridleways, pedestrian bans and motor roads. Even a
    // junction sign that might concern a different approach wins over our inference.
    if (/^traffic_sign($|:)/.test(key) && /\b(?:237|238|259|330\.1|331\.1)\b/.test(value))
      return true;
  }
  // Valhalla still applies the node's own access rules at the crossing.
  const barrier = t.get("barrier");
  return (
    (barrier !== undefined &&
      !(node && /^(bollard|block|lift_gate|cycle_barrier|motorcycle_barrier)$/.test(barrier))) ||
    t.get("locked") === "yes" ||
    t.get("hiking") === "no" ||
    t.get("hiking") === "private" ||
    t.get("informal") === "yes" ||
    t.get("trail_visibility") === "no" ||
    t.has("obstacle") ||
    t.has("military") ||
    t.get("indoor") === "yes" ||
    t.get("seasonal") === "yes" ||
    t.has("ford") ||
    t.get("highway") === "ford" ||
    t.get("motorroad") === "yes" ||
    t.get("impassable") === "yes" ||
    t.get("smoothness") === "impassable" ||
    t.has("construction") ||
    t.has("disused") ||
    t.has("abandoned") ||
    t.has("proposed")
  );
}

// Valhalla 3.9.3 drops ways with no permitted mode in graph.lua. Once walking
// keeps one in the graph, pbfgraphparser.cc treats even an MTB description as
// bicycle permission. Omit those hints from the routing copy. Keep the existing
// MTB handling on ways already routed for a vehicle (it also sets the surface).
function allowWalking(line: string, t: Tags) {
  return line.replace(/ T([^ ]+)/, (_, raw: string) => {
    const pairs = raw.split(",");
    const routed =
      t.get("emergency") === "yes" ||
      pairs.some((p) =>
        /^(bicycle|vehicle|motor_vehicle|motorcar|motorcycle|moped|mofa|hgv|bus|psv)=(yes|designated|official|permissive|destination|private)$/.test(
          p,
        ),
      );
    const keep = routed
      ? pairs
      : pairs.filter((p) => !/^mtb:(scale|scale:uphill|scale:imba|description)=/.test(p));
    // Otherwise Valhalla infers wheelchair access from our walking exception.
    if (!t.has("wheelchair")) keep.push("wheelchair=no");
    return ` T${keep.join(",")},foot=yes`;
  });
}

// Osmium emits referenced nodes before ways. Require a complete chain of
// checked German nodes, including intermediate crossings and barriers.
export async function walkingChanges(lines: Lines) {
  const allowed = new Set<number>();
  const changes: string[] = [];
  for await (const line of lines) {
    const fields = line.split(" ");
    const t = tags(fields);
    if (line.startsWith("n")) {
      if (t.has("access") || excluded(t, true)) continue;
      const x = Number(field(fields, "x"));
      const y = Number(field(fields, "y"));
      if (countryAt([x, y]) === "de") allowed.add(Number.parseInt(line.slice(1), 10));
    } else if (line.startsWith("w")) {
      if (
        !["track", "path"].includes(t.get("highway") ?? "") ||
        t.get("area") === "yes" ||
        t.has("service") ||
        excluded(t, false) ||
        !/^(agricultural|forestry|agricultural;forestry|forestry;agricultural)$/.test(
          t.get("access") ?? "",
        )
      )
        continue;
      const nodes = field(fields, "N").split(",");
      if (nodes.length >= 2 && nodes.every((n) => allowed.has(Number(n.slice(1))))) {
        changes.push(allowWalking(line, t));
      }
    }
  }
  return changes;
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw new Error("Usage: walking-access.ts extract.opl changes.opl");
  const changes = await walkingChanges(createInterface({ input: createReadStream(input) }));
  console.log(`Walking access on ${changes.length} German tracks and paths`);
  writeFileSync(output, changes.map((line) => `${line}\n`).join(""));
}
