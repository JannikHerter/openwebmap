import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { MAPLIBRE_FILE } from "./maplibre-label-direction.ts";
import { keepOutline, roof } from "./maplibre-roofs.ts";

/**
 * Draw the detail in the existing building pass. MapLibre supplies projection, terrain,
 * lighting, feature state and depth. Its other extrusion (the turn arrow) has a uniform
 * height. Aerial photos and driving have opacity below 1 and use the stock shading.
 * See docs/map-style.md#tilted-map.
 */
export const WORKER_FILE = fileURLToPath(
  import.meta.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs"),
);

// Place the eaves below the mapped height. In translucent views, flatten the roof and
// restore the ordinary wall and roof normals without needing the worker to rebuild it.
const eaves = `
#ifndef HAS_UNIFORM_u_height
    bool hip = normal.z < 0.0;
    if (hip) {
        if (u_opacity == 1.0 && normal.z != -3.0) height -= min(3.2, gradient_height * 0.36);
        if (normal.z == -1.0) normal.z = 0.0;
        else if (u_opacity < 1.0) normal = vec3(0., 0., 16384.);
    }
#endif
`;

// v_facade carries window coordinates, how glazed the wall is and the amount of visible
// detail (negative at night). The style's dark and light ramps are either side of red 0.5.
// Use the same grid on all pieces of a wall, 256 columns per z15 tile. Measure down from
// the eaves, since on terrain MapLibre extends the wall a further 10 m underground.
const vertex = `
#ifndef HAS_UNIFORM_u_height
    v_facade = vec4(0.0);
    if (u_opacity == 1.0) {
        bool night = color.r < 0.5;
        float tower = gradient_base > 0.0 ? 0.0 : smoothstep(40.0, 105.0, gradient_height);
        float lit = smoothstep(-0.88, 0.92, dot(normal.xy / 16384.0, u_lightpos.xy));
        float haze = smoothstep(1.0, 3.8, gl_Position.w / u_camera_to_center_distance);
        vec3 surface;
        if (normal.z < 0.0) {
            float seed = float(a_normal_ed.w) / 1024.0;
            vec3 clay = mix(vec3(0.66, 0.38, 0.28), vec3(0.88, 0.62, 0.46), seed);
            vec3 stone = mix(vec3(0.31, 0.39, 0.46), vec3(0.55, 0.57, 0.58), seed);
            surface = mix(clay, stone, smoothstep(0.63, 0.67, seed)) * (0.74 + 0.46 * lit);
            if (night) surface = surface * vec3(0.18, 0.25, 0.39) + vec3(0.01, 0.04, 0.09);
        } else if (normal.z > 0.0) {
            float warmth = fract(gradient_height * 0.273 + 0.2);
            surface = mix(vec3(0.70, 0.73, 0.74), vec3(0.85, 0.75, 0.64), warmth);
            surface = mix(surface, vec3(0.71, 0.8, 0.85), tower);
            if (night) surface = mix(vec3(0.16, 0.21, 0.28), vec3(0.23, 0.32, 0.45), tower);
        } else {
            vec3 light = mix(vec3(1., 0.955, 0.864), vec3(0.77, 0.88, 0.94), tower);
            vec3 shade = mix(vec3(0.57, 0.62, 0.68), vec3(0.34, 0.49, 0.61), tower);
            surface = mix(shade, light, lit);
            if (night) surface = mix(vec3(0.064, 0.105, 0.16), vec3(0.21, 0.3, 0.41), lit);
            surface *= mix(0.67, 1.04, t);
            if (gradient_base == 0.0 && gradient_height >= 3.5) {
                float rise = height - height_terrain3d_offset;
                float floors = max(1.0, floor(rise / 3.25 + 0.46));
                vec2 tile = fract(u_projection_tile_mercator_coords.xy * 32768.0) * 256.0;
                vec2 pos = tile + a_pos * (8388608.0 * u_projection_tile_mercator_coords.z);
                float horizontal = abs(normal.x - t) > abs(normal.y) ? pos.y : pos.x;
                if (hip) horizontal = float(a_normal_ed.w);
                v_facade = vec4(horizontal, (height - elevation) * floors / rise, tower, night ? haze-1.0 : 1.0-haze);
            }
        }
        v_color = vec4(mix(surface, night ? vec3(0.16, 0.24, 0.38) : vec3(0.81, 0.88, 0.94), haze * 0.76), 1.0);
        return;
    }
#endif
`;

// Fade out before the windows are too small to resolve. A hash of the floor and column
// keeps lit windows stable as the camera moves, without textures or a mesh per window.
const fragment = `
#ifndef HAS_UNIFORM_u_height
    highp vec2 uv = v_facade.xy;
    vec2 pixel = max(fwidth(uv), vec2(0.001));
    float detail = 1.0 - smoothstep(0.135, 0.44, max(pixel.x, pixel.y));
    if (v_facade.w != 0.0 && detail > 0.0) {
        vec2 span = mix(vec2(0.215, 0.245), vec2(0.468, 0.375), v_facade.z);
        vec2 rel = fract(uv) - vec2(0.5, 0.45);
        vec2 pane = clamp((span - abs(rel)) / pixel + 0.5, 0.0, 1.0);
        highp vec3 p = fract(mod(floor(uv).xyx, 256.0) * vec3(0.1031, 0.103, 0.0973));
        p += dot(p, p.yzx + 33.33);
        float light = fract((p.x + p.y) * p.z);
        vec3 glass = mix(vec3(0.19, 0.29, 0.39), vec3(0.64, 0.79, 0.91), 0.29*light + 0.36*v_facade.z - 0.31*rel.y);
        if (v_facade.w < 0.0) glass = mix(vec3(0.035, 0.083, 0.15), vec3(1.0, 0.77, 0.43), smoothstep(0.68, 0.97, light));
        float frame = clamp((0.027 - abs(rel.x)) / pixel.x, 0.0, 0.85) * (1.0 - v_facade.z);
        fragColor.rgb = mix(v_color.rgb, glass, detail * pane.x * pane.y * abs(v_facade.w) * 0.78 * (1.0 - frame));
    }
#endif
`;

function changed(hook: string): never {
  throw new Error(`MapLibre's ${hook} changed. See docs/map-style.md#tilted-map.`);
}

// Only patch the two known calls in sliceVectorTileLayer and FillExtrusionBucket.addFeature.
// Match the minified variables by position and fail the build if either site changes.
export function roofWorker(code: string): string {
  const polygon = /this\.processPolygon\(([\w$]+),([\w$]+),([\w$]+),([\w$]+),[\w$]+\);/g;
  const clip =
    /([\w$]+)=([\w$]+\(\1,([\w$]+)\.type,-([\w$]+),-\4,([\w$]+)\+\4,\5\+\4\))(?=,\1\.length!==0)/g;
  if ([...code.matchAll(polygon)].length !== 1) changed("processPolygon");
  if ([...code.matchAll(clip)].length !== 1) changed("overzoom clipping");
  const patched = code
    .replace(clip, "$1=owmKeep($1,$2,$3.properties,$5,owmShapes)")
    .replace(polygon, "if(!owmRoof(this,$1,$2,$3,$4,owmShapes.get($3.properties)))$&");
  return `${patched}\nconst owmShapes=new WeakMap(),owmKeep=${keepOutline},owmRoof=${roof};\n`;
}

function inject(shader: string, anchor: string, addition: string, before = false): string {
  if (!shader.includes(anchor) || shader.indexOf(anchor) !== shader.lastIndexOf(anchor))
    changed(anchor);
  const compact = addition.replace(/ *\n */g, "\n").replace(/ *, /g, ",");
  return shader.replace(anchor, before ? compact + anchor : anchor + compact);
}

export function shadeBuildings(code: string): string {
  const match = /fillExtrusion:[\w$]+\(\x60([^\x60]+)\x60,\x60([^\x60]+)\x60\)/g;
  const [shaders, second] = code.matchAll(match);
  if (!shaders?.[1] || !shaders[2] || second) changed("fill extrusion shaders");
  let vert = inject(shaders[2], "out vec4 v_color;", "out highp vec4 v_facade;");
  vert = inject(vert, "float elevation=", eaves, true);
  vert = inject(vert, "float colorvalue=", vertex, true);
  let frag = inject(shaders[1], "in vec4 v_color;", "in highp vec4 v_facade;");
  frag = inject(frag, "fragColor=v_color;", fragment);
  const patched = shaders[0].replace(shaders[1], frag).replace(shaders[2], vert);
  return code.replace(shaders[0], () => patched);
}

export function maplibreBuildings(): Plugin {
  return {
    name: "owm-maplibre-buildings",
    transform(code, id) {
      const file = id.split("?")[0];
      if (file === MAPLIBRE_FILE) return { code: shadeBuildings(code), map: null };
      if (file === WORKER_FILE) return { code: roofWorker(code), map: null };
    },
  };
}
