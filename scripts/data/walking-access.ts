/** Pedestrian exceptions for the routing extract only. See docs/data-sources/walking-access.md. */
import { createReadStream, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { countryAt } from "../../packages/shared/src/countries.ts";

type Lines = AsyncIterable<string> | Iterable<string>;
type Tags = Map<string, string>;
interface Way {
  line: string;
  nodes: number[];
  supported: boolean;
}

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

function excluded(t: Tags, kind: string) {
  for (const [key, value] of t) {
    // Never replace a way's own foot rule. A walking route or crossing marked
    // for pedestrians is compatible with walking on the way.
    if (kind !== "w" && key === "foot" && (value === "yes" || value === "designated")) continue;
    if (/^(foot$|foot:|access:)/.test(key)) return true;
    // Dedicated cycleways, bridleways, pedestrian bans and motor roads. Even a
    // junction sign that might concern a different approach wins over our inference.
    if (/^traffic_sign($|:)/.test(key) && /\b(?:237|238|259|330\.1|331\.1)\b/.test(value))
      return true;
  }
  // Valhalla still applies the node's own access rules at the crossing.
  const barrier = t.get("barrier");
  return (
    (barrier !== undefined &&
      !(
        kind === "n" && /^(bollard|block|lift_gate|cycle_barrier|motorcycle_barrier)$/.test(barrier)
      )) ||
    t.get("locked") === "yes" ||
    t.has("military") ||
    t.get("motorroad") === "yes" ||
    t.get("impassable") === "yes" ||
    t.get("smoothness") === "impassable" ||
    t.has("construction") ||
    t.has("disused") ||
    t.has("abandoned") ||
    t.has("proposed")
  );
}

// In a sorted extract the ways precede their relations. A route name alone
// can describe a suggested itinerary. Require evidence of waymarking.
export async function walkingCandidates(lines: Lines) {
  const ways = new Map<number, Way>();
  for await (const line of lines) {
    const fields = line.split(" ");
    const t = tags(fields);
    if (excluded(t, line.charAt(0))) continue;
    if (line.startsWith("w")) {
      if (
        !["track", "path"].includes(t.get("highway") ?? "") ||
        t.get("area") === "yes" ||
        !/^(agricultural|forestry|agricultural;forestry|forestry;agricultural)$/.test(
          t.get("access") ?? "",
        )
      )
        continue;
      const nodes = field(fields, "N")
        .split(",")
        .map((n) => Number(n.slice(1)));
      // Only a sign on the way itself identifies what the restriction applies to.
      const supported = /(?:^|[,;])\s*DE:(?:250|260)(?=\s*[,;]|$)/i.test(
        t.get("traffic_sign") ?? "",
      );
      if (nodes.length >= 2)
        ways.set(Number.parseInt(line.slice(1), 10), { line, nodes, supported });
    } else if (line.startsWith("r")) {
      if (
        t.get("type") !== "route" ||
        !["foot", "hiking"].includes(t.get("route") ?? "") ||
        !(t.get("osmc:symbol") || t.get("symbol") || t.get("trailblazed") === "yes") ||
        ["symbol", "osmc:symbol", "trailblazed"].some((k) => /^(no|none)$/.test(t.get(k) ?? "")) ||
        t.has("state") ||
        t.has("access")
      )
        continue;
      for (const member of field(fields, "M").split(",")) {
        if (!/^w\d+@(forward|backward)?$/.test(member)) continue;
        const way = ways.get(Number.parseInt(member.slice(1), 10));
        if (way) way.supported = true;
      }
    }
  }
  return [...ways.values()].filter((w) => w.supported);
}

// Valhalla 3.9.3 drops ways with no permitted mode in graph.lua. Once walking
// keeps one in the graph, pbfgraphparser.cc treats even an MTB description as
// bicycle permission. Omit those hints from the routing copy. Keep the existing
// MTB handling on ways already routed for a vehicle (it also sets the surface).
function allowWalking(way: Way) {
  return way.line.replace(/ T([^ ]+)/, (_, raw: string) => {
    const pairs = raw.split(",");
    const routed = pairs.some((p) =>
      /^(bicycle|vehicle|motor_vehicle|motorcar|motorcycle|moped|hgv|bus|psv|taxi)=(yes|designated|official|permissive)$/.test(
        p,
      ),
    );
    const keep = routed
      ? pairs
      : pairs.filter((p) => !/^mtb:(scale|scale:uphill|scale:imba|description)=/.test(p));
    return ` T${keep.join(",")},foot=yes`;
  });
}

export async function walkingChanges(ways: Way[], lines: Lines) {
  const allowed = new Set<number>();
  for await (const line of lines) {
    if (!line.startsWith("n")) continue;
    const fields = line.split(" ");
    const t = tags(fields);
    if (t.has("access") || excluded(t, "n")) continue;
    const x = Number(field(fields, "x"));
    const y = Number(field(fields, "y"));
    if (countryAt([x, y]) === "de") allowed.add(Number.parseInt(line.slice(1), 10));
  }
  // Every node must pass the checks, including at the national border.
  return ways.filter((w) => w.nodes.every((n) => allowed.has(n))).map(allowWalking);
}

if (import.meta.main) {
  const [input, mode, output] = process.argv.slice(2);
  if (!input || !mode || !output)
    throw new Error("Usage: walking-access.ts ways.opl --ids|nodes.opl output");
  const lines = (file: string) => createInterface({ input: createReadStream(file) });
  const ways = await walkingCandidates(lines(input));
  if (mode === "--ids") {
    const ids = new Set(ways.flatMap((w) => w.nodes));
    writeFileSync(output, [...ids].map((id) => `n${id}\n`).join(""));
  } else {
    const changes = await walkingChanges(ways, lines(mode));
    console.log(`Walking access on ${changes.length} German tracks and paths`);
    writeFileSync(output, changes.map((line) => `${line}\n`).join(""));
  }
}
