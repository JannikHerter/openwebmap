import type { Position } from "@openwebmap/shared";
import {
  greekGridToWgs84,
  isn93ToWgs84,
  lambertConic,
  lks94ToWgs84,
  transverseMercator,
  type Unproject,
} from "@openwebmap/shared/projections";
import { describe, expect, it } from "vitest";

/** Reference values from PROJ (pyproj 3.7, grid → its own longitude and latitude). */
const GRIDS: Array<[name: string, unproject: Unproject, points: Array<[Position, Position]>]> = [
  [
    "Greek Grid (EPSG:2100 → 4326)",
    greekGridToWgs84,
    [
      [
        [488325, 4206389],
        [23.868713707, 38.007694802],
      ],
    ],
  ],
  [
    "ISN93 (EPSG:3057)",
    isn93ToWgs84,
    [
      [
        [444689.44, 536844.39],
        [-20.18707098, 65.32582603],
      ],
      [
        [356000, 408000],
        [-21.95916695, 64.14450772],
      ],
      [
        [720000, 500000],
        [-14.34460019, 64.92730499],
      ],
    ],
  ],
  [
    "LKS-94 (EPSG:3346)",
    lks94ToWgs84,
    [
      [
        [450768.2891666369, 6105852.962843302],
        [23.2288721, 55.08598602],
      ],
      [
        [320000, 6180000],
        [21.13463145, 55.72114148],
      ],
    ],
  ],
  [
    "Lambert 93 (EPSG:2154)",
    lambertConic({ lat1: 44, lat2: 49, lat0: 46.5, lon0: 3, x0: 700_000, y0: 6_600_000 }),
    [
      [
        [652000, 6862000],
        [2.34581196, 48.85624814],
      ],
      [
        [120000, 6800000],
        [-4.79582585, 48.04249177],
      ],
    ],
  ],
  [
    "UTM 30N (EPSG:25830)",
    transverseMercator({ lon0: -3, k0: 0.9996, x0: 500_000, y0: 0 }),
    [
      [
        [440000, 4474000],
        [-3.70719912, 40.41446049],
      ],
      [
        [780000, 4600000],
        [0.35469237, 41.50270794],
      ],
    ],
  ],
];

describe("map projections", () => {
  it.each(GRIDS)("%s agrees with PROJ", (_name, unproject, points) => {
    for (const [[x, y], [lon, lat]] of points) {
      const p = unproject(x, y);
      expect(p[0]).toBeCloseTo(lon, 7);
      expect(p[1]).toBeCloseTo(lat, 7);
    }
  });
});
