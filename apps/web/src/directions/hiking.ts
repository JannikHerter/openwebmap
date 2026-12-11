/** On foot: a walk keeps to plain paths (SAC T1 at most), a hike takes mountain paths too. */
export type WalkType = "walk" | "hike";

/**
 * Hardest path a hike may use, on the SAC hiking scale (OSM `sac_scale`): 1 = T1 hiking,
 * 2 = T2 mountain hiking, 3 = T3 demanding mountain hiking, 4 = T4 alpine hiking,
 * 5 = T5 demanding alpine hiking, 6 = T6 difficult alpine hiking.
 */
export const SAC_LEVELS = [1, 2, 3, 4, 5, 6] as const;
export const DEFAULT_HIKE_DIFFICULTY = 3;
