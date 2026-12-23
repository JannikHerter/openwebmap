/**
 * The colour tables of the map style (ADR 0015). Every colour the basemap layers draw comes
 * from one of these, so a new look (the planned cool one) is a new table, not new layers.
 * The road tints stay pale on purpose: the traffic layer draws green/yellow/orange/red on top,
 * and must not be mistaken for a road class.
 */

export interface Palette {
  /** Land, and the background behind everything. */
  earth: string;
  /** Zoomed-out land cover (zoom 0–7). */
  cover: {
    farmland: string;
    grassland: string;
    forest: string;
    scrub: string;
    barren: string;
    urban: string;
    glacier: string;
  };
  green: {
    park: string;
    forest: string;
    grass: string;
    scrub: string;
    cemetery: string;
    garden: string;
  };
  area: {
    residential: string;
    commercial: string;
    industrial: string;
    hospital: string;
    school: string;
    pitch: string;
    pitchOutline: string;
    sand: string;
    rock: string;
    wetland: string;
    military: string;
    pedestrian: string;
    platform: string;
    aerodrome: string;
    runway: string;
    parking: string;
  };
  water: string;
  waterLine: string;
  waterLabel: string;
  building: string;
  buildingOutline: string;
  road: {
    motorway: string;
    trunk: string;
    primary: string;
    secondary: string;
    tertiary: string;
    minor: string;
    service: string;
    pedestrian: string;
    /** The outline of every road; major roads a little darker in `casingMajor`. */
    casing: string;
    casingMajor: { motorway: string; trunk: string; primary: string; secondary: string };
    /** Major roads up to zoom 8, where they have no casing yet; fades into the fill by 10. */
    low: { motorway: string; trunk: string; primary: string; secondary: string };
    tunnel: string;
    bridgeCasing: string;
  };
  path: { foot: string; cycle: string; track: string; steps: string; bridle: string };
  rail: string;
  railDash: string;
  ferry: string;
  boundary: { country: string; region: string };
  label: {
    road: string;
    roadMajor: string;
    halo: string;
    place: string;
    placeMinor: string;
    subplace: string;
    region: string;
    country: string;
    housenumber: string;
    oneway: string;
  };
}

export type PoiCategory =
  | "food"
  | "shopping"
  | "services"
  | "health"
  | "public"
  | "education"
  | "culture"
  | "transport"
  | "nature"
  | "lodging";

export const POI_CATEGORIES: readonly PoiCategory[] = [
  "food",
  "shopping",
  "services",
  "health",
  "public",
  "education",
  "culture",
  "transport",
  "nature",
  "lodging",
];

/** Icon circle and label colour per POI category, for a light and a dark map. */
export const POI_COLORS: Record<"light" | "dark", Record<PoiCategory, string>> = {
  light: {
    food: "#d4692a",
    shopping: "#9b46b0",
    services: "#4f6c8a",
    health: "#cf3a3a",
    public: "#0f6e74",
    education: "#8f6236",
    culture: "#c2366d",
    transport: "#2b66c6",
    nature: "#3f8a2e",
    lodging: "#4a3fa8",
  },
  dark: {
    food: "#ee9a5f",
    shopping: "#d39be6",
    services: "#9fb5cc",
    health: "#f08080",
    public: "#5cc0c4",
    education: "#d4ab80",
    culture: "#f08aa9",
    transport: "#82acf2",
    nature: "#8dcd7a",
    lodging: "#a59cf0",
  },
};

/** Warm light look, the default (CoMaps-like tones, pale roads). */
export const WARM_LIGHT: Palette = {
  earth: "#f3eee4",
  cover: {
    farmland: "#eef0d6",
    grassland: "#e2ecc8",
    forest: "#cfe2b4",
    scrub: "#dfe8c3",
    barren: "#efe7d4",
    urban: "#ebe4d7",
    glacier: "#ffffff",
  },
  green: {
    park: "#d3e8b5",
    forest: "#c2dba3",
    grass: "#dcebc2",
    scrub: "#d5e3b6",
    cemetery: "#d2e0c3",
    garden: "#dbe9c6",
  },
  area: {
    residential: "#ece6da",
    commercial: "#f1e2dd",
    industrial: "#e6e0e3",
    hospital: "#f6e0de",
    school: "#f2ead2",
    pitch: "#cbe5bd",
    pitchOutline: "#a9cf98",
    sand: "#f5e6bf",
    rock: "#e3dccd",
    wetland: "#d3e6dc",
    military: "#f0ded6",
    pedestrian: "#f8f5ef",
    platform: "#e4dfd6",
    aerodrome: "#e8e5ec",
    runway: "#d3d0da",
    parking: "#ebe7e0",
  },
  water: "#a7d3e7",
  waterLine: "#8fc6df",
  waterLabel: "#2f6f96",
  building: "#e2dace",
  buildingOutline: "#c9bdab",
  road: {
    motorway: "#f8c08c",
    trunk: "#fbcf9b",
    primary: "#fde0a3",
    secondary: "#fff0b6",
    tertiary: "#ffffff",
    minor: "#ffffff",
    service: "#fdfcf9",
    pedestrian: "#f6f2ea",
    casing: "#d6ccbb",
    casingMajor: {
      motorway: "#d58a4f",
      trunk: "#d69a5c",
      primary: "#d5ab68",
      secondary: "#d2bc7a",
    },
    low: { motorway: "#e59a5e", trunk: "#e8ac6c", primary: "#e9c27f", secondary: "#e6d39a" },
    tunnel: "#f6f1e8",
    bridgeCasing: "#9f9585",
  },
  path: {
    foot: "#b0806a",
    cycle: "#4a78c9",
    track: "#a2835a",
    steps: "#9a6b55",
    bridle: "#6a9a4c",
  },
  rail: "#9d978d",
  railDash: "#f3eee4",
  ferry: "#4f86c2",
  boundary: { country: "#9a88a8", region: "#bcaec6" },
  label: {
    road: "#4f473c",
    roadMajor: "#3b342b",
    halo: "#fffbf3",
    place: "#2c2721",
    placeMinor: "#4a433a",
    subplace: "#7a7064",
    region: "#9a8fa6",
    country: "#8a7f96",
    housenumber: "#8a7d6c",
    oneway: "#9a9081",
  },
};

/** The dark look (one for every light look). */
export const DARK: Palette = {
  earth: "#1d2025",
  cover: {
    farmland: "#20251f",
    grassland: "#1f2820",
    forest: "#1b2a20",
    scrub: "#202721",
    barren: "#25241f",
    urban: "#23252a",
    glacier: "#2c3036",
  },
  green: {
    park: "#1f3024",
    forest: "#1a2c20",
    grass: "#213026",
    scrub: "#222d24",
    cemetery: "#222c25",
    garden: "#212e25",
  },
  area: {
    residential: "#23262c",
    commercial: "#2a2528",
    industrial: "#26252b",
    hospital: "#2e2427",
    school: "#2a2822",
    pitch: "#213326",
    pitchOutline: "#2d4532",
    sand: "#2d2a21",
    rock: "#2a2926",
    wetland: "#1f2b2a",
    military: "#2c2524",
    pedestrian: "#2a2d33",
    platform: "#2c2f35",
    aerodrome: "#25252c",
    runway: "#33333c",
    parking: "#272a30",
  },
  water: "#1f3a4f",
  waterLine: "#28506b",
  waterLabel: "#7fb3d6",
  building: "#2c3037",
  buildingOutline: "#3c414a",
  road: {
    motorway: "#8a6644",
    trunk: "#7f6545",
    primary: "#6e6247",
    secondary: "#5d5a49",
    tertiary: "#525760",
    minor: "#4a4f58",
    service: "#40444c",
    pedestrian: "#33363d",
    casing: "#15171b",
    casingMajor: {
      motorway: "#15171b",
      trunk: "#15171b",
      primary: "#15171b",
      secondary: "#15171b",
    },
    low: { motorway: "#a87b50", trunk: "#987650", primary: "#7f7150", secondary: "#686450" },
    tunnel: "#2a2d33",
    bridgeCasing: "#0d0e11",
  },
  path: {
    foot: "#9a7b6b",
    cycle: "#6f93d6",
    track: "#8c7655",
    steps: "#a08070",
    bridle: "#7da364",
  },
  rail: "#6b6e75",
  railDash: "#1d2025",
  ferry: "#5d8fc4",
  boundary: { country: "#8b7f99", region: "#5f586a" },
  label: {
    road: "#c9c4ba",
    roadMajor: "#e2ddd3",
    halo: "#1d2025",
    place: "#ece8e0",
    placeMinor: "#cfc9bf",
    subplace: "#8f897f",
    region: "#8a8296",
    country: "#9a92a6",
    housenumber: "#8d877d",
    oneway: "#7a766e",
  },
};

/**
 * What a shield looks like: the same on every map, modelled on the road signs. Which country uses
 * which is in shield-table.ts; the sprite builder draws one stretchable image per entry
 * (scripts/build-sprites.ts), as a rounded box unless it has a `shape`:
 * - `hex`: a box whose top and bottom edges rise to a flat point in the middle, the motorway number
 *   of Germany (Zeichen 405) and most of south-east Europe
 * - `cut`: a box with cut corners, the motorway number of Italy and Albania
 *
 * The first six are older than the others. Apps already installed know only those, so the shield
 * tiles name one of them too (`like`, for looks they don't have).
 */
export const SHIELD_LOOKS = {
  blue: { fill: "#1f5fae", text: "#ffffff", border: "#ffffff" },
  yellow: { fill: "#f6cf1a", text: "#111111", border: "#111111" },
  // neutral: no number sign, or none we have a source for
  white: { fill: "#ffffff", text: "#222222", border: "#8c8c8c" },
  // a white sign with a black number and border
  outlined: { fill: "#ffffff", text: "#111111", border: "#111111" },
  red: { fill: "#d42a2f", text: "#ffffff", border: "#ffffff" },
  green: { fill: "#24894a", text: "#ffffff", border: "#ffffff" },
  orange: { fill: "#f28c1e", text: "#111111", border: "#111111", like: "yellow" },
  // yellow numbers
  "green-gold": { fill: "#1d7340", text: "#ffd83d", border: "#ffffff", like: "green" },
  "blue-gold": { fill: "#1f5fae", text: "#ffd83d", border: "#ffd83d", like: "blue" },
  "blue-hex": { fill: "#1f5fae", text: "#ffffff", border: "#ffffff", shape: "hex", like: "blue" },
  "red-hex": { fill: "#d42a2f", text: "#ffffff", border: "#ffffff", shape: "hex", like: "red" },
  "green-hex": { fill: "#24894a", text: "#ffffff", border: "#ffffff", shape: "hex", like: "green" },
  "gold-hex": { fill: "#1d7340", text: "#ffd83d", border: "#ffd83d", shape: "hex", like: "green" },
  "orange-hex": {
    fill: "#f28c1e",
    text: "#111111",
    border: "#111111",
    shape: "hex",
    like: "yellow",
  },
  "green-cut": { fill: "#24894a", text: "#ffffff", border: "#ffffff", shape: "cut", like: "green" },
} as const satisfies Record<
  string,
  { fill: string; text: string; border: string; shape?: "hex" | "cut"; like?: string }
>;

export type ShieldLook = keyof typeof SHIELD_LOOKS;
