import type { LayerSpecification } from "maplibre-gl";

/**
 * The layers of the themes (theme.ts) that say in a popup what they are (RoutePopups.tsx). The
 * texts come with each theme's own code, so nothing of it is in the first load.
 */
export const THEME_CLICK_LAYERS = [
  "owm-pistes-areas",
  "owm-pistes-casing",
  "owm-pistes-nordic-casing",
  "owm-pistes-sled",
  "owm-pistes-hike",
  "owm-pistes-tour",
  "owm-pistes-drag-lifts",
  "owm-lifts",
  "owm-lifts-ticks",
  "owm-cycleways-hit",
  "owm-cycleways-sides-hit",
  "owm-trails-hit",
  "owm-trails-places",
];

/** The huts of the hiking map: a tap opens the card that every place of the map has. */
export const HUTS_LAYER = "owm-trails-huts";

/** A theme's layer of places: it goes among those of the basemap, not under the labels. */
export const isPlace = ({ metadata }: LayerSpecification) =>
  !!(metadata as { "owm:place"?: true } | undefined)?.["owm:place"];

/** What the popup says of a line: its name, what it is, and what to know about it. */
export type Describe = (p: Record<string, unknown>) => {
  name: string;
  kind: string;
  note?: string | undefined;
};

const describers = new Map<string, Describe>();
export const describeTheme = (source: string, describe: Describe) => {
  describers.set(source, describe);
};
export const themeAt = (f: { source: string; properties: Record<string, unknown> }) =>
  describers.get(f.source)?.(f.properties);
