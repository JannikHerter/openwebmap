/** The layers of pistes and lifts (style.ts) that say in a popup what they are (map/RoutePopups.tsx). */
export const PISTE_CLICK_LAYERS = [
  "owm-pistes-areas",
  "owm-pistes-casing",
  "owm-pistes-nordic-casing",
  "owm-pistes-sled",
  "owm-pistes-hike",
  "owm-pistes-tour",
  "owm-pistes-drag-lifts",
  "owm-lifts",
  "owm-lifts-ticks",
];

/** What the popup says of a piste or lift: its name, what it is, and what to know about it. */
export type Describe = (p: Record<string, unknown>) => { name: string; kind: string; note: string };

let describer: Describe | undefined;
/** The texts come with the layer's own code (PisteLayer.tsx). */
export const describePistes = (own: Describe) => {
  describer = own;
};
export const pisteAt: (...args: Parameters<Describe>) => ReturnType<Describe> | undefined = (p) =>
  describer?.(p);
