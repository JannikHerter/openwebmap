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
  earth: "#f6f4ed",
  cover: {
    farmland: "#edf1de",
    grassland: "#dceecf",
    forest: "#b9dfbc",
    scrub: "#d7e8c9",
    barren: "#efe7d4",
    urban: "#e7e7e2",
    glacier: "#ffffff",
  },
  green: {
    park: "#c3e8c5",
    forest: "#addbb7",
    grass: "#d5eecf",
    scrub: "#cbe4bc",
    cemetery: "#cbded0",
    garden: "#d5ebcb",
  },
  area: {
    residential: "#eaebe7",
    commercial: "#f2e6e2",
    industrial: "#e5e4ec",
    hospital: "#f8e0e5",
    school: "#f6ecd4",
    pitch: "#b4e2be",
    pitchOutline: "#84c69b",
    sand: "#f5e6bf",
    rock: "#e3dccd",
    wetland: "#d3e6dc",
    military: "#f0ded6",
    pedestrian: "#faf8f4",
    platform: "#dedfdb",
    aerodrome: "#e8e5ec",
    runway: "#d3d0da",
    parking: "#e3e6e7",
  },
  water: "#9bd6f0",
  waterLine: "#70bfe3",
  waterLabel: "#205f88",
  building: "#deddd7",
  buildingOutline: "#c5c3ba",
  road: {
    motorway: "#f8c08c",
    trunk: "#fbcf9b",
    primary: "#fde0a3",
    secondary: "#fff0b6",
    tertiary: "#ffffff",
    minor: "#ffffff",
    service: "#fdfcf9",
    pedestrian: "#f6f2ea",
    casing: "#c9cdc9",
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
  rail: "#999d9e",
  railDash: "#f6f4ed",
  ferry: "#4f86c2",
  boundary: { country: "#9a88a8", region: "#bcaec6" },
  label: {
    road: "#3e4851",
    roadMajor: "#303b44",
    halo: "#fffefa",
    place: "#1e2e38",
    placeMinor: "#3d4951",
    subplace: "#606e76",
    region: "#766d84",
    country: "#716580",
    housenumber: "#696e70",
    oneway: "#7c8284",
  },
};

/** The dark look (one for every light look). */
export const DARK: Palette = {
  earth: "#141f2b",
  cover: {
    farmland: "#19282b",
    grassland: "#172e2d",
    forest: "#11332f",
    scrub: "#1b2b2c",
    barren: "#232932",
    urban: "#202c3b",
    glacier: "#2c3036",
  },
  green: {
    park: "#173b36",
    forest: "#12332f",
    grass: "#1d3836",
    scrub: "#213830",
    cemetery: "#20332f",
    garden: "#1b3532",
  },
  area: {
    residential: "#1d2938",
    commercial: "#2c2a38",
    industrial: "#252939",
    hospital: "#372737",
    school: "#302e31",
    pitch: "#19423a",
    pitchOutline: "#2d4532",
    sand: "#2d2a21",
    rock: "#2a2926",
    wetland: "#1f2b2a",
    military: "#2c2524",
    pedestrian: "#293645",
    platform: "#303b49",
    aerodrome: "#252c3b",
    runway: "#33333c",
    parking: "#243141",
  },
  water: "#124563",
  waterLine: "#206085",
  waterLabel: "#82c8eb",
  building: "#2c3b4e",
  buildingOutline: "#415267",
  road: {
    motorway: "#9d7452",
    trunk: "#907256",
    primary: "#807359",
    secondary: "#706c58",
    tertiary: "#526277",
    minor: "#45566b",
    service: "#3c4c61",
    pedestrian: "#324050",
    casing: "#101a27",
    casingMajor: {
      motorway: "#101a27",
      trunk: "#101a27",
      primary: "#101a27",
      secondary: "#101a27",
    },
    low: { motorway: "#a87b50", trunk: "#987650", primary: "#7f7150", secondary: "#686450" },
    tunnel: "#293645",
    bridgeCasing: "#0d0e11",
  },
  path: {
    foot: "#9a7b6b",
    cycle: "#6f93d6",
    track: "#8c7655",
    steps: "#a08070",
    bridle: "#7da364",
  },
  rail: "#606e80",
  railDash: "#141f2b",
  ferry: "#5d8fc4",
  boundary: { country: "#8b7f99", region: "#5f586a" },
  label: {
    road: "#c7d5e4",
    roadMajor: "#e3eaf3",
    halo: "#141f2b",
    place: "#f3f7fc",
    placeMinor: "#d0dbe7",
    subplace: "#9aafc1",
    region: "#a99dbd",
    country: "#b5aaca",
    housenumber: "#a3b5c6",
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
