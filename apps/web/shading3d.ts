import { eaves, facadeFragment, facadeVertex } from "./maplibre-facades.ts";
import { structureFragment, structureHeight, structureVertex } from "./maplibre-materials.ts";
import { streetFragment, streetVertex } from "./maplibre-streets.ts";
import { surfaceFragment, surfaceVertex } from "./maplibre-surfaces.ts";
import { canopyFragment, canopyVertex } from "./maplibre-woods.ts";

const parts = {
  structureHeight,
  structureVertex,
  structureFragment,
  eaves,
  facadeFragment,
  facadeVertex,
  streetFragment,
  streetVertex,
  surfaceFragment,
  surfaceVertex,
  canopyFragment,
  canopyVertex,
};

export type Part = keyof typeof parts;

/** These blocks change no attributes or uniforms. The renderer can keep the
 * original vertex layout and the programs it compiled for the flat map. */
export function light(source: string) {
  return source.replace(/\/\*owm:(\w+)\*\//g, (_, key: Part) => parts[key]);
}
