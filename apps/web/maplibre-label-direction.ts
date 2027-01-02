import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Names along roads keep their direction while the map turns: a small change to MapLibre's own
 * code, made when Vite loads it (dev server, builds, tests). docs/map-style.md#names-keep-their-direction
 *
 * MapLibre turns a name along a line over when its last letter is left of its first, and decides
 * that anew in every frame. In navigation the road ahead runs straight up the screen, exactly
 * between the two, so each tiny turn of the map turned its names over, and back a moment later.
 */

/** A label in one of MapLibre's tiles: a view of row `_pos1 / size` of the tile's table of labels. */
interface PlacedLabel {
  _structArray: { length: number; owmDrawn?: Uint8Array };
  _pos1: number;
  size: number;
}

interface ClipPoint {
  x: number;
  y: number;
}

/**
 * Whether a label has to be turned over, from where its first and last letter are on the screen
 * when it isn't (clip space: -1 to 1, y up). The first time it is drawn: when it reads from right
 * to left, as in MapLibre. After that it keeps its direction until it reads more than 20 degrees
 * past the vertical, as in the Android app (apps/android/maplibre/patches/0024-*).
 *
 * Its source text is put into MapLibre's file, so it can't use anything from outside itself.
 */
function turnsOver(
  label: PlacedLabel,
  first: ClipPoint,
  last: ClipPoint,
  aspectRatio: number,
): boolean {
  const labels = label._structArray;
  // one byte per label of the tile. 0: not drawn yet, 1: as the line runs, 2: turned over
  labels.owmDrawn ??= new Uint8Array(labels.length);
  const row = label._pos1 / label.size;
  const drawn = labels.owmDrawn[row];
  // to the right and up, in the same unit
  const right = (last.x - first.x) * aspectRatio;
  const up = last.y - first.y;
  const margin = drawn ? 0.342 * Math.sqrt(right * right + up * up) : 0; // sin(20°)
  const over = drawn === 2 ? right <= margin : right < -margin;
  labels.owmDrawn[row] = over ? 2 : 1;
  return over;
}

const NAME = "[\\w$]+";
/** `requiresOrientationChange` in MapLibre's src/symbol/projection.ts, whatever its names are minified to */
const RULE = new RegExp(
  `(function (${NAME})\\(${NAME},(${NAME}),(${NAME}),(${NAME}))(\\)\\{[^{}]*\\{useVertical:!0\\}[^{}]*)\\3\\.x>\\4\\.x(\\)\\?\\{needsFlipping:!0\\})`,
  "g",
);

/** MapLibre's code with `turnsOver` as its rule. Throws when the code isn't what it was made for. */
export function keepLabelDirections(code: string): string {
  const [rule, ...more] = code.matchAll(RULE);
  const [, , name = ""] = rule ?? [];
  // it is asked for names of several letters and for single letters, each with the label at hand
  const call = new RegExp(
    `(?<![\\w$])(${name.replaceAll("$", "\\$")}\\((${NAME})\\.writingMode,${NAME},${NAME},${NAME})\\)`,
    "g",
  );
  const calls = rule ? [...code.matchAll(call)].length : 0;
  if (!rule || more.length > 0 || calls !== 2)
    throw new Error(
      `maplibre-label-direction.ts doesn't fit this version of MapLibre (${rule ? 1 + more.length : 0} rules, ${calls} calls instead of 1 and 2). See docs/map-style.md#names-keep-their-direction.`,
    );
  const changed = code
    .replace(call, "$1,$2)")
    .replace(RULE, "$1,owmLabel$6owmTurnsOver(owmLabel,$3,$4,$5)$7");
  return `${changed}\nconst owmTurnsOver = ${turnsOver};\n`;
}

/** MapLibre's file, as `import("maplibre-gl")` finds it. */
export const MAPLIBRE_FILE = fileURLToPath(import.meta.resolve("maplibre-gl"));

export function maplibreLabelDirection(): Plugin {
  return {
    name: "owm-maplibre-label-direction",
    // The dev server would bundle MapLibre on its own, without this plugin. It is one file without
    // imports, so there is nothing to bundle.
    config: () => ({ optimizeDeps: { exclude: ["maplibre-gl"] } }),
    transform(code, id) {
      if (id.split("?")[0] !== MAPLIBRE_FILE) return;
      return { code: keepLabelDirections(code), map: null };
    },
  };
}
