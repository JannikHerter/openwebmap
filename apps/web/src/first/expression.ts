/**
 * The part of MapLibre's style expressions that our areas, lines and place names use. The start
 * map (first.ts) draws with the map's own style, so there is no second one to keep up to date.
 * basemap.test.ts … first/style.test.ts checks it against MapLibre's own evaluation.
 */
export type Value = string | number | boolean;
export type Props = Record<string, Value>;
export interface Feature {
  /** 1 point, 2 line, 3 polygon */
  type: number;
  props: Props;
}

const TYPES = ["Unknown", "Point", "LineString", "Polygon"];

type Color = [r: number, g: number, b: number, a: number];
/** "#rgb", "#rrggbb" or "rgba(…)" */
export function parseColor(text: string): Color {
  if (text[0] === "#") {
    const hex = text.length < 6 ? text.replace(/[^#]/g, "$&$&") : text;
    const n = Number.parseInt(hex.slice(1, 7), 16);
    return [n >> 16, (n >> 8) & 255, n & 255, 1];
  }
  const [r = 0, g = 0, b = 0, a = 1] = (text.match(/[\d.]+/g) ?? []).map(Number);
  return [r, g, b, a];
}

function mix(a: unknown, b: unknown, t: number): unknown {
  if (typeof a === "number") return a + ((b as number) - a) * t;
  const from = parseColor(a as string);
  const to = parseColor(b as string);
  // mixed as MapLibre does, with the alpha multiplied in
  const alpha = from[3] + (to[3] - from[3]) * t;
  const [red, green, blue] = [0, 1, 2].map((i) => {
    const x = (from[i] as number) * from[3];
    return (x + ((to[i] as number) * to[3] - x) * t) / (alpha || 1);
  });
  return `rgba(${red},${green},${blue},${alpha})`;
}

export function evaluate(e: unknown, zoom: number, f: Feature): unknown {
  // a plain value, or a list of numbers (dashes)
  if (!Array.isArray(e) || typeof e[0] !== "string") return e;
  const v = (i: number) => evaluate(e[i], zoom, f);
  const n = e.length;
  switch (e[0]) {
    case "literal":
      return e[1];
    case "zoom":
      return zoom;
    case "get":
      return f.props[e[1] as string];
    case "has":
      return f.props[e[1] as string] !== undefined;
    case "geometry-type":
      return TYPES[f.type];
    case "!":
      return !v(1);
    case "==":
      return v(1) === v(2);
    case "!=":
      return v(1) !== v(2);
    case "<":
      return (v(1) as number) < (v(2) as number);
    case ">":
      return (v(1) as number) > (v(2) as number);
    case "<=":
      return (v(1) as number) <= (v(2) as number);
    case ">=":
      return (v(1) as number) >= (v(2) as number);
    case "in":
      return (v(2) as unknown[]).includes(v(1));
    case "all":
      for (let i = 1; i < n; i++) if (!v(i)) return false;
      return true;
    case "any":
      for (let i = 1; i < n; i++) if (v(i)) return true;
      return false;
    case "+":
    case "*": {
      let result = v(1) as number;
      for (let i = 2; i < n; i++)
        result = e[0] === "+" ? result + (v(i) as number) : result * (v(i) as number);
      return result;
    }
    case "to-number":
      for (let i = 1; i < n; i++) {
        const x = Number(v(i) ?? 0);
        if (!Number.isNaN(x)) return x;
      }
      return 0;
    case "coalesce":
      for (let i = 1; i < n; i++) {
        const x = v(i);
        if (x !== undefined && x !== null) return x;
      }
      return undefined;
    case "case":
      for (let i = 1; i < n - 1; i += 2) if (v(i)) return v(i + 1);
      return v(n - 1);
    case "match": {
      const x = v(1);
      for (let i = 2; i < n - 1; i += 2) {
        const label = e[i] as unknown;
        if (Array.isArray(label) ? label.includes(x) : label === x) return v(i + 1);
      }
      return v(n - 1);
    }
    case "step": {
      const x = v(1) as number;
      let i = 2;
      while (i + 1 < n && x >= (e[i + 1] as number)) i += 2;
      return v(i);
    }
    case "interpolate": {
      const x = v(2) as number;
      if (x <= e[3] || n < 6) return v(4);
      let i = 5;
      while (i < n && x > e[i]) i += 2;
      if (i >= n) return v(n - 1);
      const low = e[i - 2] as number;
      const range = (e[i] as number) - low;
      const base = e[1][0] === "exponential" ? (e[1][1] as number) : 1;
      const t = base === 1 ? (x - low) / range : (base ** (x - low) - 1) / (base ** range - 1);
      return mix(v(i - 1), v(i + 1), t);
    }
  }
  throw new Error(`expression ${e[0]}`);
}

/** The properties a value reads: features that agree on them look the same at every zoom. */
export function propsRead(e: unknown, into: Set<string> = new Set()): Set<string> {
  if (!Array.isArray(e)) return into;
  if ((e[0] === "get" || e[0] === "has") && typeof e[1] === "string") into.add(e[1]);
  else if (e[0] !== "literal") for (const part of e) propsRead(part, into);
  return into;
}
