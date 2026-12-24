import { writeFileSync } from "node:fs";
import { Kernel } from "./sim/kernel.ts";
import { makeCountry } from "./world/country.ts";
import { osmPbf } from "./world/osm.ts";

/** `node packages/bottle/src/osm.ts <seed> <file.osm.pbf>`: a seed's country, for engines that read OSM. */
const [seed, file] = process.argv.slice(2);
if (!seed || !file) throw new Error("osm.ts <seed> <file.osm.pbf>");
const { random } = new Kernel({ seed: Number(seed), start: 0 });
writeFileSync(file, osmPbf(makeCountry(random.fork("country")).roads));
