import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { MAPLIBRE_FILE } from "./maplibre-label-direction.ts";
import { keepOutline, roof } from "./maplibre-roofs.ts";
import { streetFragment, streetVertex } from "./maplibre-streets.ts";
import { surfaceFragment, surfaceVertex } from "./maplibre-surfaces.ts";
import { canopy, canopyFragment, canopyVertex, clearPaths } from "./maplibre-woods.ts";

/**
 * The web map draws its detail in MapLibre's own fill, line and extrusion programs.
 * Keep stock shading on the other views, including the translucent buildings over
 * aerial photos and in navigation. See docs/map-style.md#tilted-map.
 */
export const WORKER_FILE = fileURLToPath(
  import.meta.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs"),
);

// Place the eaves below the mapped height. In translucent views, flatten the roof and
// restore the ordinary wall and roof normals without needing the worker to rebuild it.
const eaves = `
#ifndef HAS_UNIFORM_u_height
    bool pitched = normal.z < 0.0;
    bool gable = normal.z <= -4.;
    if (pitched) {
        if (u_opacity == 1.0 && normal.z != -3. && normal.z != -6.) height -= min(3.2, gradient_height * 0.36);
        if (normal.z == -1.0) normal.z = 0.0;
        else if (u_opacity < 1.0) normal = vec3(0., 0., 16384.);
    }
#endif
`;

// On walls v_facade carries window coordinates, the number of storeys (its
// fraction selects attic or glass) and the detail weight (negative at night).
// Negative z marks roof planes (-1) and gable ends (-2).
// The style's dark and light ramps are either side of red 0.5.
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
        vec2 tile = fract(u_projection_tile_mercator_coords.xy * 32768.0) * 256.0;
        vec2 pos = tile + a_pos * (8388608.0 * u_projection_tile_mercator_coords.z);
        float warmth = fract(gradient_height * 0.273 + 0.2);
        vec3 surface;
        if (normal.z < 0.0 && !gable) {
            float seed = float(a_normal_ed.w) / 1024.0;
            vec3 clay = mix(vec3(0.66, 0.38, 0.28), vec3(0.88, 0.62, 0.46), seed);
            vec3 stone = mix(vec3(0.31, 0.39, 0.46), vec3(0.55, 0.57, 0.58), seed);
            surface = mix(clay, stone, smoothstep(0.63, 0.67, seed)) * (0.74 + 0.46 * lit);
            if (night) surface = surface * vec3(0.18, 0.25, 0.39) + vec3(0.01, 0.04, 0.09);
            vec2 slope = normalize(normal.xy);
            v_facade = vec4(dot(pos,vec2(slope.y,-slope.x)), dot(pos,slope), -1., normal.z == -3. ? 1. : 0.);
        } else if (normal.z > 0.0) {
            surface = mix(vec3(0.49, 0.56, 0.61), vec3(0.80, 0.71, 0.62), warmth);
            surface = mix(surface, vec3(0.71, 0.8, 0.85), tower);
            if (night) surface = mix(vec3(0.16, 0.21, 0.28), vec3(0.23, 0.32, 0.45), tower);
        } else {
            vec3 light = mix(vec3(1., 0.955, 0.864), vec3(0.77, 0.88, 0.94), tower);
            vec3 shade = mix(vec3(0.57, 0.62, 0.68), vec3(0.34, 0.49, 0.61), tower);
            surface = mix(shade, light, lit);
            float stone = pitched ? float(a_normal_ed.w) / 1024. : warmth;
            surface *= mix(vec3(.94,.97,1.04), vec3(1.04,.89,.76), stone*(1.-tower));
            if (night) surface = mix(vec3(0.064, 0.105, 0.16), vec3(0.21, 0.3, 0.41), lit);
            surface *= mix(0.67, 1.04, t);
            if (gable) {
                bool peak = normal.z == -6.;
                v_facade = vec4(peak ? .0 : (normal.z == -4. ? -1. : 1.), peak ? 1. : .0, -2., night ? -1. : 1.);
            } else if (gradient_base == 0.0 && gradient_height >= 3.5) {
                float rise = height - height_terrain3d_offset;
                float floors = max(1.0, floor(rise / 3.25 + 0.46));
                float horizontal = abs(normal.x - t) > abs(normal.y) ? pos.y : pos.x;
                if (pitched) horizontal = float(a_normal_ed.w);
                bool attic = !pitched && rise >= 11. && rise < 30.;
                v_facade = vec4(horizontal, (height - elevation) * floors / rise, floors + (attic ? .5 : .25*tower), night ? haze-1.0 : 1.0-haze);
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
    if (v_facade.z < -1.5) {
        vec2 opening = clamp((vec2(.107,.16) - abs(uv - vec2(.0,.32))) / pixel + .5, 0., 1.);
        float edge = 1.-smoothstep(.0,.09,1.-uv.y-abs(uv.x));
        fragColor.rgb *= 1. - .23*edge;
        fragColor.rgb = mix(fragColor.rgb, v_facade.w < 0. ? vec3(.90,.73,.47) : vec3(.20,.29,.36), detail*opening.x*opening.y);
    } else if (v_facade.z < 0.0 && detail > 0.0) {
        float joint = abs(fract(uv.y*8.) - .5);
        float seam = clamp((.055-joint)/(8.*pixel.y)+.5, 0., 1.);
        float ridge = smoothstep(.91,1.,v_facade.w);
        fragColor.rgb *= 1. + detail * (.23*ridge-.19*seam*(1.-smoothstep(.025,.065,pixel.y)));
    } else if (v_facade.w != 0.0 && detail > 0.0) {
        float floors = floor(v_facade.z + .1);
        bool attic = v_facade.z - floors > .4;
        float tower = attic ? 0. : (v_facade.z - floors)*4.;
        float base = floors > 1. ? clamp((uv.y-floors+1.)/pixel.y+.5, 0., 1.) : 0.;
        float cap = attic ? clamp((.91-uv.y)/pixel.y+.5, 0., 1.) : 0.;
        vec2 span = mix(vec2(0.215, 0.245), vec2(0.468, 0.375), tower) - cap*.049 + base*vec2(.078,.114);
        vec2 rel = fract(uv) - vec2(0.5, 0.45);
        vec2 pane = clamp((span - abs(rel)) / pixel + 0.5, 0.0, 1.0);
        highp vec3 p = fract(mod(floor(uv).xyx, 256.0) * vec3(0.1031, 0.103, 0.0973));
        p += dot(p, p.yzx + 33.33);
        float light = fract((p.x + p.y) * p.z);
        vec3 glass = mix(vec3(0.14, 0.24, 0.34), vec3(0.64, 0.79, 0.91), 0.38*light + 0.36*tower - 0.56*rel.y);
        if (v_facade.w < 0.0) glass = mix(vec3(0.035, 0.083, 0.15), vec3(1.0, 0.77, 0.43), smoothstep(0.68, 0.97, light));
        float frame = clamp((0.027 - abs(rel.x)) / pixel.x, 0.0, 0.85) * (1.0 - tower);
        float weight = detail * abs(v_facade.w);
        float eave = clamp((.15-uv.y)/pixel.y+.5, 0., 1.);
        float rim = clamp((.055-uv.y)/pixel.y+.5, 0., 1.);
        float sill = clamp((.042-abs(rel.y-span.y-.025))/pixel.y, 0., 1.) * pane.x;
        float cornice = attic ? clamp((.08-abs(uv.y-.94))/pixel.y, 0., 1.) : 0.;
        float ledge = clamp((.075 - abs(uv.y-floors+1.))/pixel.y, 0., 1.);
        vec3 wall = v_color.rgb * (1. + weight * (.24*sill-.25*eave+.42*rim+.31*cornice-.2*base+.31*ledge-cap*vec3(.36,.26,.14)));
        fragColor.rgb = mix(wall, glass, weight * pane.x * pane.y * .83 * (1.0 - frame));
    }
#endif
`;

function changed(hook: string): never {
  throw new Error(`MapLibre's ${hook} changed. See docs/map-style.md#tilted-map.`);
}

// Match the minified variables by position and fail the build if any site changes.
export function roofWorker(code: string): string {
  const slice = /let\{extent:([\w$]+)\}=([\w$]+),([\w$]+)=2\*\*\([\w$]+\.z-[\w$]+\.z\)/g;
  const populate =
    /\(([\w$]+)\[([\w$]+)\.id\]=\2\.createBucket\(\{[^{}]+\}\)\)\.populate\([\w$]+,[\w$]+,(?=this\.tileID\.canonical\))/g;
  const polygon = /this\.processPolygon\(([\w$]+),([\w$]+),([\w$]+),([\w$]+),[\w$]+\);/g;
  const clip =
    /([\w$]+)=([\w$]+\(\1,([\w$]+)\.type,-([\w$]+),-\4,([\w$]+)\+\4,\5\+\4\))(?=,\1\.length!==0)/g;
  if ([...code.matchAll(polygon)].length !== 1) changed("processPolygon");
  if ([...code.matchAll(slice)].length !== 1) changed("overzoom scale");
  if ([...code.matchAll(clip)].length !== 1) changed("overzoom clipping");
  if ([...code.matchAll(populate)].length !== 1) changed("WorkerTile.parse");
  const patched = code
    // At z18+ the 16 px clip cuts through wide roads. Keep two cells of
    // the z15 road mask on either side, within the tile vertex range.
    .replace(slice, '$&,owmPad=$2.name==="roads"?Math.min($1-1,$1*$3/128):0')
    .replace(clip, "$4=Math.max($4,owmPad),$1=owmKeep($1,$2,$3.properties,$5,owmShapes)")
    // Keep the road mask local to this one worker bucket, out of the transfer to the renderer.
    .replace(
      populate,
      '$&$2.id==="owm-canopy"?(owmPaths.set($1[$2.id],{roads:this.data.layers.roads}),this.tileID.canonical):',
    )
    .replace(
      polygon,
      'if(!(this.layerIds[0]==="owm-canopy"?owmCanopy(this,$1,$2,$3,$4,owmPaths.get(this),owmClear):owmRoof(this,$1,$2,$3,$4,owmShapes.get($3.properties))))$&',
    );
  return `${patched}\nconst owmShapes=new WeakMap(),owmPaths=new WeakMap(),owmClear=${clearPaths},owmKeep=${keepOutline},owmCanopy=${canopy},owmRoof=${roof};\n`;
}

function inject(shader: string, anchor: string, addition: string, before = false): string {
  if (!shader.includes(anchor) || shader.indexOf(anchor) !== shader.lastIndexOf(anchor))
    changed(anchor);
  const compact = addition
    .replace(/\/\/[^\n]*/g, "")
    .replace(/ *\n[\n ]*/g, "\n")
    .replace(/ *, /g, ",");
  return shader.replace(anchor, before ? compact + anchor : anchor + compact);
}

/** MapLibre packages each program as two shader strings, fragment first. Keep
 * all the minified-code assumptions here, away from the graphics code. */
function program(
  code: string,
  name: "fill" | "line" | "fillExtrusion",
  varying: string,
  vertex: (source: string) => string,
  fragment: (source: string) => string,
): string {
  const match = new RegExp(
    `\\b${name}:[\\w$]+\\(\\x60([^\\x60]+)\\x60,\\x60([^\\x60]+)\\x60\\)`,
    "g",
  );
  const [shaders, second] = code.matchAll(match);
  if (!shaders?.[1] || !shaders[2] || second) changed(`${name} shaders`);
  const [whole, originalFragment, originalVertex] = shaders;
  const frag = fragment(inject(originalFragment, "void main()", `in highp ${varying};\n`, true));
  const vert = vertex(inject(originalVertex, "void main()", `out highp ${varying};\n`, true));
  return code.replace(whole, () =>
    whole.replace(originalFragment, frag).replace(originalVertex, vert),
  );
}

// Installed by value in the renderer. Only the full 3D style includes the
// canopy. The program cache keys include these defines, so the flat map
// compiles none of the extra line or fill shading.
function surfaceProgram(
  manager: { map: { getLayer(name: string): unknown } },
  layer: { id: string },
) {
  if (!manager.map.getLayer("owm-canopy")) return;
  switch (layer.id) {
    case "water":
      return ["#define OWM_WATER"];
    case "landuse_park":
      return ["#define OWM_GRASS"];
    case "landuse_farm":
      return ["#define OWM_ROWS"];
    case "roads_major":
    case "roads_highway":
    case "roads_bridges_major":
      return ["#define OWM_MAIN"];
    case "roads_minor":
    case "roads_bridges":
      return ["#define OWM_STREET"];
    case "roads_minor_casing":
    case "roads_major_casing":
    case "roads_highway_casing":
    case "roads_bridges_casing":
      return ["#define OWM_CURB"];
  }
}

function shadeBuildings(code: string): string {
  // Select variants when the renderer chooses a program. Keep the extra work
  // out of the flat map, routes, navigation arrows and all other lines and fills.
  const lines =
    /(function [\w$]+\([\w$]+,([\w$]+),([\w$]+),[\w$]+,[\w$]+\)\{)([^{}]*\x60lineGradientSDF\x60[^{}]*\{[^{}]*\.useProgram\(([\w$]+),[\w$]+)\)/g;
  const fills =
    /(function [\w$]+\(([\w$]+),([\w$]+),[\w$]+,[\w$]+,[\w$]+,[\w$]+,[\w$]+\)\{)([^{}]*\x60fillOutlinePattern\x60[^{}]*\{[^{}]*\.useProgram\(([\w$]+),[\w$]+)\)/g;
  if ([...code.matchAll(lines)].length !== 1) changed("drawLineTiles");
  if ([...code.matchAll(fills)].length !== 1) changed("drawFillTiles");
  const variants = code
    .replace(lines, "$1const owm=owmSurface($2,$3);$4,!1,owm)")
    .replace(fills, '$1const owm=owmSurface($2,$3);$4,!1,$5==="fill"?owm:void 0)');

  const streets = program(
    variants,
    "line",
    "vec2 v_street",
    (v) => inject(v, "float halfwidth=width/2.0;", streetVertex),
    (f) => inject(f, "fragColor=color*(alpha*opacity);", streetFragment),
  );
  const surfaces = program(
    streets,
    "fill",
    "vec3 v_surface",
    (v) => inject(v, "gl_Position=projectTile(a_pos+u_fill_translate,a_pos);", surfaceVertex),
    (f) => inject(f, "fragColor=color*opacity;", surfaceFragment),
  );
  const buildings = program(
    surfaces,
    "fillExtrusion",
    "vec4 v_facade",
    (v) => {
      const trees = inject(v, "vec3 normal=vec3(a_normal_ed.xyz);", canopyVertex);
      const heights = inject(trees, "float elevation=", eaves, true);
      return inject(heights, "float colorvalue=", vertex, true);
    },
    (f) => inject(f, "fragColor=v_color;", canopyFragment + fragment),
  );
  return `${buildings}\nconst owmSurface=${surfaceProgram};\n`;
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
