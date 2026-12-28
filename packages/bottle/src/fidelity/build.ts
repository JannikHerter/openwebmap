import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildTar, trafficTile } from "@openwebmap/valhalla-traffic/testing";
import { osmPbf } from "../world/osm.ts";
import type { Roads } from "../world/roads.ts";

/**
 * Where the real Valhalla is: a folder with `valhallajs/package` (npm @valhallajs/valhallajs
 * 3.9.3, unpacked), `shimlibs` (libselinux for systems without it) and `tz.sqlite` (make-tz.py).
 * Not a dependency of this package: 128 MB, and only the comparison needs it.
 */
if (!process.env.BOTTLE_VALHALLA)
  throw new Error("BOTTLE_VALHALLA=<folder with the real Valhalla> (src/fidelity)");
export const ENGINE = resolve(process.env.BOTTLE_VALHALLA);
export const PACKAGE = join(ENGINE, "valhallajs/package");
const PROGRAMS = join(PACKAGE, `linux/${process.arch}`);
export const LIBRARIES = { LD_LIBRARY_PATH: join(ENGINE, "shimlibs") };

// biome-ignore lint/suspicious/noExplicitAny: Valhalla's configuration
type Config = any;

/** Valhalla's own configuration with our changes (scripts/data/valhalla-limits.sh). */
function configFor(dir: string): Config {
  const c: Config = JSON.parse(
    execFileSync("python3", ["-I", join(PACKAGE, "valhalla_build_config")], { encoding: "utf8" }),
  );
  Object.assign(c.mjolnir, {
    tile_dir: join(dir, "tiles"),
    tile_extract: join(dir, "valhalla_tiles.tar"),
    traffic_extract: join(dir, "traffic.tar"),
    admin: join(dir, "admins.sqlite"),
    timezone: join(ENGINE, "tz.sqlite"),
    concurrency: 1,
    id_table_size: 1_000_000, // a bit per OSM id: 1.3 billion by default
  });
  c.mjolnir.logging = { type: "" };
  for (const part of ["loki", "thor", "odin", "meili"]) c[part].logging = { type: "" };
  const limits = c.service_limits;
  for (const costing of ["auto", "truck", "motorcycle"])
    Object.assign(limits[costing], { max_distance: 2_000_000, max_locations: 10 });
  Object.assign(limits.bicycle, { max_distance: 450_000, max_locations: 10 });
  Object.assign(limits.pedestrian, { max_distance: 300_000, max_locations: 10 });
  Object.assign(limits.trace, { max_distance: 200_000, max_shape: 16_000, max_search_radius: 100 });
  limits.max_alternates = 2;
  const { customizable } = c.meili;
  if (!customizable.includes("breakage_distance")) customizable.push("breakage_distance");
  c.meili.grid.cache_size = 200;
  c.thor.clear_reserved_memory = true;
  return c;
}

/** Builds Valhalla's graph of the roads in a folder: tiles, both archives, valhalla.json. */
export function buildReal(roads: Roads, folder: string): Record<string, number> {
  // the programs run in it
  const dir = resolve(folder);
  const osm = osmPbf(roads);
  const file = join(dir, "country.osm.pbf");
  // the same roads as last time
  if (existsSync(join(dir, "traffic.tar")) && existsSync(file) && readFileSync(file).equals(osm))
    return {};
  // only what an earlier build made is thrown away
  const mark = join(dir, ".bottle-build");
  if (existsSync(dir) && readdirSync(dir).length && !existsSync(mark))
    throw new Error(`${dir} has files that aren't from a build: choose another folder`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "tiles"), { recursive: true });
  writeFileSync(mark, "");
  writeFileSync(file, osm);
  const config = join(dir, "valhalla.json");
  writeFileSync(config, JSON.stringify(configFor(dir), null, 1));
  const took: Record<string, number> = {};
  const run = (program: string) => {
    const began = performance.now();
    try {
      const out = execFileSync(join(PROGRAMS, program), ["-c", config, "country.osm.pbf"], {
        cwd: dir,
        env: { ...process.env, ...LIBRARIES },
        stdio: ["ignore", "pipe", "pipe"],
      });
      writeFileSync(join(dir, `${program}.log`), out);
    } catch (error) {
      const { stdout, stderr } = error as { stdout: Buffer; stderr: Buffer };
      throw new Error(`${program}: ${stdout}${stderr}`);
    }
    took[program] = Math.round(performance.now() - began);
  };
  run("valhalla_build_admins");
  run("valhalla_build_tiles");
  extract(dir);
  return took;
}

/** `valhalla_tiles.tar` and an empty `traffic.tar`, as valhalla_build_extract makes them. */
export function extract(dir: string): void {
  const tiles = join(dir, "tiles");
  const paths = (readdirSync(tiles, { recursive: true }) as string[])
    .filter((p) => p.endsWith(".gph"))
    .sort();
  if (!paths.length) throw new Error("the build made no tiles");
  const all = paths.map((path): [string, Buffer] => [path, readFileSync(join(tiles, path))]);
  writeFileSync(join(dir, "valhalla_tiles.tar"), buildTar(all));
  const speeds = all.map(([path, tile]): [string, Buffer] => {
    const id = Number(tile.readBigUInt64LE(0) & ((1n << 46n) - 1n));
    const edges = Number((tile.readBigUInt64LE(40) >> 21n) & ((1n << 21n) - 1n));
    return [path, trafficTile(id, edges)];
  });
  writeFileSync(join(dir, "traffic.tar"), buildTar(speeds));
}
