/**
 * Icons Lucide doesn't have, drawn on the same 24-unit grid with the same round strokes.
 * Each entry is a list of paths; `faded` paths are drawn at reduced opacity (e.g. the branch
 * not taken at a fork). Maneuver geometry follows the Codex icon review (2026-11-20).
 */
export const custom: Record<string, Array<{ d: string; faded?: boolean; filled?: boolean }>> = {
  // contour lines: nested closed isolines around a summit
  contours: [
    {
      d: "M3.5 14.5c0-5 4.2-9.5 9.5-9.5 4.6 0 7.5 3 7.5 6.5 0 4.3-3.9 8.5-9.5 8.5-4.4 0-7.5-1.7-7.5-5.5z",
    },
    {
      d: "M7.5 14c0-2.8 2.3-5 5.2-5 2.3 0 3.8 1.4 3.8 3.2 0 2.3-2 4.3-4.9 4.3-2.4 0-4.1-.8-4.1-2.5z",
    },
    { d: "M12 12.6h.01", filled: true },
  ],
  // traffic light: housing + three filled lamps
  traffic: [
    { d: "M10 2h4a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3z" },
    { d: "M12 5.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
    { d: "M12 10.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
    { d: "M12 15.75a1.25 1.25 0 1 0 0 2.5a1.25 1.25 0 1 0 0-2.5z", filled: true },
  ],
  // u-turns: enter from below, hairpin over the top, arrow pointing back down
  "uturn-left": [{ d: "M19 21V9a7 7 0 0 0-14 0v10" }, { d: "M2 16l3 3 3-3" }],
  "uturn-right": [{ d: "M5 21V9a7 7 0 0 1 14 0v10" }, { d: "M16 16l3 3 3-3" }],
  // sharp turns: enter from below, turn back down-sideways
  "arrow-sharp-left": [{ d: "M17 21V6L5 17" }, { d: "M5 10v7h7" }],
  "arrow-sharp-right": [{ d: "M7 21V6l12 11" }, { d: "M19 10v7h-7" }],
  // roundabout (counter-clockwise for right-hand traffic): enter from below, arc around
  // (via right, top, left) with the arrow showing the direction of travel
  "roundabout-enter": [{ d: "M12 21v-5A6 6 0 1 0 6 10" }, { d: "M3 7l3 3 3-3" }],
  // leave the roundabout: from below a quarter around and out to the right; rest of the ring faded
  "roundabout-exit": [
    { d: "M18 10A6 6 0 1 0 12 16", faded: true },
    { d: "M12 21v-5A6 6 0 0 0 18 10h4" },
    { d: "M19 7l3 3-3 3" },
  ],
  // both mirrored, for left-hand traffic
  "roundabout-enter-clockwise": [{ d: "M12 21v-5A6 6 0 1 1 18 10" }, { d: "M21 7l-3 3-3-3" }],
  "roundabout-exit-clockwise": [
    { d: "M6 10A6 6 0 1 1 12 16", faded: true },
    { d: "M12 21v-5A6 6 0 0 1 6 10h-4" },
    { d: "M5 7l-3 3 3 3" },
  ],
  // merges: a lane joins the main stem
  "merge-right": [
    { d: "M5 21c0-6 10-6 10-11V3" },
    { d: "M11 7l4-4 4 4" },
    { d: "M15 21v-8", faded: true },
  ],
  "merge-left": [
    { d: "M19 21c0-6-10-6-10-11V3" },
    { d: "M5 7l4-4 4 4" },
    { d: "M9 21v-8", faded: true },
  ],
  // forks: shared stem, arrow only on the branch to take
  "keep-right": [
    { d: "M12 21v-8" },
    { d: "M12 13L5 5", faded: true },
    { d: "M12 13l7-8" },
    { d: "M14 5h5v5" },
  ],
  "keep-left": [
    { d: "M12 21v-8" },
    { d: "M12 13l7-8", faded: true },
    { d: "M12 13L5 5" },
    { d: "M5 10V5h5" },
  ],
};
