/** Where the map opens without a place in the address. The start map (src/first) draws it too. */
export const DEFAULT_VIEW = {
  center: [8.6, 51.3] as [number, number],
  zoom: 5.6,
  bearing: 0,
  pitch: 0,
};

/** How far the start map can zoom in before MapLibre takes over. */
export const FIRST_MAX_ZOOM = DEFAULT_VIEW.zoom + 3;
