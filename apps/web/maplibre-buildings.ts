import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { MAPLIBRE_FILE } from "./maplibre-label-direction.ts";
import { keepOutline } from "./maplibre-roofs.ts";
import { finishSites, hasSites, queryHeights, site, sites, unit } from "./maplibre-sites.ts";
import type { Part } from "./shading3d.ts";

/**
 * The web map draws its detail in MapLibre's own fill, line and extrusion programs.
 * Keep stock shading on the turn arrow and the translucent buildings over
 * aerial photos. See docs/map-style.md#tilted-map.
 */
export const WORKER_FILE = fileURLToPath(
  import.meta.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs"),
);

function changed(hook: string): never {
  throw new Error(`MapLibre's ${hook} changed. See docs/map-style.md#tilted-map.`);
}

// Match the minified variables by position and fail the build if any site changes.
export function roofWorker(code: string): string {
  const slice = /let\{extent:([\w$]+)\}=([\w$]+),([\w$]+)=2\*\*\(([\w$]+)\.z-[\w$]+\.z\)/g;
  const overzoom =
    /for\(let ([\w$]+) of Object\.values\(([\w$]+)\.layers\)\)\{let ([\w$]+)=[\w$]+\(\1,[\w$]+,[\w$]+\.canonical\);\3\.length>0&&([\w$]+)\.addLayer\(\3\)\}/g;
  const populate =
    /\(([\w$]+)\[([\w$]+)\.id\]=\2\.createBucket\(\{[^{}]+\}\)\)\.populate\(([\w$]+),([\w$]+),(this\.tileID\.canonical)(?=\))/g;
  // classifyRings drops straight railway sections from a MultiLineString.
  const rings =
    /(for\(let [\w$]+ of )([\w$]+\(([\w$]+),500\))(?=\)\{let [\w$]+=\{x:0,y:0,sampleCount:0\})/g;
  const polygon = /this\.processPolygon\(([\w$]+),([\w$]+),([\w$]+),([\w$]+),[\w$]+\);/g;
  const clip =
    /([\w$]+)=([\w$]+\(\1,([\w$]+)\.type,-([\w$]+),-\4,([\w$]+)\+\4,\5\+\4\))(?=,\1\.length!==0)/g;
  if ([...code.matchAll(rings)].length !== 1) changed("extrusion rings");
  if ([...code.matchAll(polygon)].length !== 1) changed("processPolygon");
  if ([...code.matchAll(slice)].length !== 1) changed("overzoom scale");
  if ([...code.matchAll(overzoom)].length !== 1) changed("overzoom layers");
  if ([...code.matchAll(clip)].length !== 1) changed("overzoom clipping");
  if ([...code.matchAll(populate)].length !== 1) changed("WorkerTile.parse");
  const patched = code
    // Gather the points as the worker walks the source layers, before clipping.
    // Keep only coordinates, never the entire parent tile in the overzoom cache.
    .replace(overzoom, (loop, _layer, source, _slice, target) => {
      // Know the counters and rail bridges before measuring any buildings.
      // MapLibre sorts the layer names for its feature index on both sides.
      const layers = `Object.values(${source}.layers)`;
      const walk = loop
        .replace(layers, `${layers}.sort((a,b)=>(a.name==="buildings")-(b.name==="buildings"))`)
        .replace(".canonical)", ".canonical,owmNearby)");
      return `const owmNearby=(${source}.layers.buildings||${source}.layers.landuse)?owmNewSites(${source}.layers.landuse,${source}.layers.roads):null;${walk}if(owmNearby)owmSites.set(${target}.layers,owmFinish(owmNearby));`;
    })
    // At z18+ the 16 px clip cuts through wide roads. Keep two cells of
    // the z15 road mask on either side, within the tile vertex range.
    .replace(
      slice,
      '$&,owmPad=$2.name==="roads"?Math.min($1-1,$1*$3/128):0,owmSpan=$1*$3/48,owmReach=$2.name==="buildings"||$2.name==="pois"?16/owmUnit($4):0,owmLabels=$3>=8,owmWater=$2.name==="water",owmOutlines=$2.name==="buildings"||$2.name==="landuse",owmPoints=arguments[3]&&owmHasSites($2,arguments[3])?arguments[3]:null',
    )
    .replace(
      clip,
      "owmPoints&&owmSite(owmPoints,$3.properties,$1[0]?.[0],$5,owmLabels,$3.id,$1,owmWater&&$3.type===3,owmSpan,owmReach),$4=Math.max($4,owmPad),$1=owmOutlines?owmKeep($1,$2,$3.properties,$5,owmShapes,owmPoints,owmReach):$2",
    )
    // Await the separate geometry chunk once per worker. If it is unavailable
    // (e.g. offline), normal buildings still draw. Never extrude a whole forest.
    .replace(populate, (call, buckets, layer, features, options, tile) => {
      const prep = `owmModels?owmContexts.set(${buckets}[${layer}.id],owmModels.prepare(${buckets}[${layer}.id],${features},this.data.layers,${options}.featureIndex,${tile},owmSites.get(this.data.layers),owmShapes,${layer}._globalState)):(${options}.featureIndex.owmMissingModels=true)`;
      const detailed = `(${layer}.id==="owm-canopy"||${layer}.id==="owm-transport-3d"||(${layer}.id==="owm-buildings-3d"&&${layer}.paint.get("fill-extrusion-opacity")===1))`;
      const load = 'owmModels??=await(owmImport??=import("/models3d.ts").catch(()=>null))';
      return call.replace(
        ",this.tileID.canonical",
        `,(${tile}.z>=15&&${detailed}&&((${load}),${prep}),${tile})`,
      );
    })
    .replace(rings, '$1(this.layerIds[0]==="owm-transport-3d"?[$3]:$2)')
    .replace(
      polygon,
      'const owmModel=owmModels?.model(this,$1,$2,$3,$4,owmShapes.get($3.properties),owmContexts.get(this));if(owmModel!==true&&(owmModel||(this.layerIds[0]!=="owm-canopy"&&this.layerIds[0]!=="owm-transport-3d"))){const owmFrom=this.layoutVertexArray.length;$&if(owmModel)owmModels.mark(this.layoutVertexArray,owmFrom,owmModel)}',
    );
  return `${patched}\nlet owmModels,owmImport;const owmContexts=new WeakMap(),owmShapes=new WeakMap(),owmSites=new WeakMap(),owmUnit=${unit},owmNewSites=${sites},owmHasSites=${hasSites},owmFinish=${finishSites},owmSite=${site},owmKeep=${keepOutline};\n`;
}

const part = (key: Part) => `/*owm:${key}*/`;

function inject(shader: string, anchor: string, addition: string, before = false): string {
  if (!shader.includes(anchor) || shader.indexOf(anchor) !== shader.lastIndexOf(anchor))
    changed(anchor);
  return shader.replace(anchor, before ? addition + anchor : anchor + addition);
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
  const declarations = (direction: "in" | "out") =>
    `${direction} highp ${varying};\n` +
    (name === "fillExtrusion"
      ? `#ifdef OWM_DRIVE\n${direction} highp vec2 v_focus;\n#endif\n`
      : "");
  const frag = fragment(inject(originalFragment, "void main()", declarations("in"), true));
  const vert = vertex(inject(originalVertex, "void main()", declarations("out"), true));
  const prepared = whole
    .slice(name.length + 1)
    .replace(originalFragment, frag)
    .replace(originalVertex, vert);
  return code.replace(whole, () => `${name}:owmRegister(${prepared})`);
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
    case "earth":
    case "landuse_residential":
      return ["#define OWM_GROUND"];
    case "water":
      return ["#define OWM_WATER"];
    case "landuse_park":
    case "landuse_pitch":
      return ["#define OWM_GRASS"];
    case "landuse_farm":
      return ["#define OWM_ROWS"];
    case "owm-bridge-deck":
      return ["#define OWM_DECK"];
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

function extrusionProgram(
  layer: { id: string; paint: { get(key: string): unknown } },
  detailed: boolean,
) {
  if (layer.id === "owm-turn-arrow") return ["#define OWM_TURN"];
  if (!detailed) return;
  return layer.paint.get("fill-extrusion-vertical-gradient")
    ? ["#define OWM_3D"]
    : ["#define OWM_3D", "#define OWM_DRIVE"];
}

// MapLibre has already uploaded the ground colours and a centroid for every roof.
// The solid building program has no pattern on texture unit 0. Terrain uses 2/3.
// Only z17 resolves individual roofs and trees. Never substitute a
// coarser ground tile while the matching photo is loading.
export function roofColour(
  manager: {
    map: {
      getLayer(name: string): unknown;
      style: {
        tileManagers: Record<
          string,
          {
            getTile(id: unknown):
              | {
                  texture?: { bind(filter: number, wrap: number, min: number): void };
                }
              | undefined;
          }
        >;
      };
    };
  },
  layer: { id: string },
  context: { gl: WebGL2RenderingContext; activeTexture: { set(unit: number): void } },
  coord: { canonical: { z: number }; scaledTo(z: number): unknown },
) {
  const z = 17;
  if (
    (layer.id !== "owm-buildings-3d" && layer.id !== "owm-canopy") ||
    coord.canonical.z < z ||
    !manager.map.getLayer("owm-ground")
  )
    return;
  const source = manager.map.style.tileManagers["owm-imagery"];
  const texture = source?.getTile(coord.scaledTo(z))?.texture;
  if (!texture) return;
  const { gl } = context;
  context.activeTexture.set(gl.TEXTURE0);
  texture.bind(gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_NEAREST);
  return [`#define OWM_PHOTO ${2 ** z}.`];
}

/** Only street names and house numbers in the tilted style should test
 * against the depth that solid buildings have already written. Keep the
 * buffer read-only so a text halo can't mask its own letters or a route.
 * A screen-facing number loses z in the label plane. Reconstruct the
 * horizontal plane through its anchor in device coordinates. A constant
 * depth clips the lower half of the glyph against the nearer roof edge. */
function streetLabels(code: string) {
  const draw =
    /(function [\w$]+\([\w$]+,([\w$]+),([\w$]+),[\w$,]+\)\{let [^{}]+?\x60symbol-sort-key\x60[^{}]+?=)([\w$]+)\.getDepthModeForSublayer\(0,([\w$]+)\.ReadOnly\)(,[\w$]+=\3\._unevaluatedLayout\.hasValue\(\x60text-variable-anchor\x60\)[^{}]+\{[^{}]+?\4\.useProgram\([\w$]+\([\w$,]+\),[\w$]+)\)/g;
  if ([...code.matchAll(draw)].length !== 1) changed("drawSymbolElements");
  const symbols = code.replace(draw, (_match, start, manager, layer, frame, depth, program) => {
    const active = `(${layer}.id==="address_label"||${layer}.id==="roads_labels_minor"||${layer}.id==="roads_labels_major")&&${frame}.projectedCamera.pitch>=35&&${manager}.map.getLayer("owm-canopy")`;
    return (
      start.replace("{let ", `{let owmOcclude=${active},`) +
      `owmOcclude?new ${depth}(${frame}.context.gl.LEQUAL,${depth}.ReadOnly,${frame}.depthRangeFor3D):${frame}.getDepthModeForSublayer(0,${depth}.ReadOnly)${program},!1,owmOcclude?["#define OWM_OCCLUDE"]:void 0)`
    );
  });
  return inject(
    symbols,
    "gl_Position=finalPos;v_data0=a_tex/u_texsize;",
    `
#ifdef OWM_OCCLUDE
    vec4 depth = (u_pitch_with_map ? finalPos : projectedPoint) + 1.5 * u_projection_matrix[2];
    vec3 anchor = depth.xyz / depth.w;
    gl_Position.z = anchor.z * finalPos.w;
    if (!u_pitch_with_map) {
        vec4 x = u_projection_matrix[0], y = u_projection_matrix[1];
        vec3 n = cross(x.xyz - anchor * x.w, y.xyz - anchor * y.w);
        if (abs(n.z) > 1e-10)
            gl_Position.z += dot(n.xy, anchor.xy * finalPos.w - finalPos.xy) / n.z;
    }
#endif
`,
  );
}

export function shadeBuildings(code: string): string {
  // Select variants when the renderer chooses a program. Keep the extra work
  // out of the flat map, routes, navigation arrows and all other lines and fills.
  const lines =
    /(function [\w$]+\([\w$]+,([\w$]+),([\w$]+),[\w$]+,[\w$]+\)\{)([^{}]*\x60lineGradientSDF\x60[^{}]*\{[^{}]*\.useProgram\(([\w$]+),[\w$]+)\)/g;
  const fills =
    /(function [\w$]+\(([\w$]+),([\w$]+),[\w$]+,[\w$]+,[\w$]+,[\w$]+,[\w$]+\)\{)([^{}]*\x60fillOutlinePattern\x60[^{}]*\{[^{}]*\.useProgram\(([\w$]+),[\w$]+)\)/g;
  const extrusions =
    /(function [\w$]+\(([\w$]+),([\w$]+),[\w$,]+\)\{let ([\w$]+)=[\w$]+\.context,[^{}]*\x60fill-extrusion-pattern\x60[^{}]*;for\(let ([\w$]+) of [\w$]+\)\{[^{}]*?continue;)([^{}]*\.useProgram\([\w$]+\?\x60fillExtrusionPattern\x60:\x60fillExtrusion\x60,[\w$]+)\)([^{}]+,)([\w$]+\.terrain)(&&[\w$]+\.centroidVertexBuffer\))/g;
  if ([...code.matchAll(extrusions)].length !== 1) changed("drawExtrusionTiles");
  if ([...code.matchAll(lines)].length !== 1) changed("drawLineTiles");
  if ([...code.matchAll(fills)].length !== 1) changed("drawFillTiles");
  const loadLayers = "this.sourceLayerCoder=new ";
  // The workers can build meshes while their shaders download. Don't cache a
  // plain program under a detailed variant's key or draw those packed vertices
  // with the stock shader in the meantime.
  const variants = inject(
    streetLabels(code),
    loadLayers,
    "if(this.owmHeights)owmQueryHeights(this.vtLayers?.buildings,this.owmHeights,this.owmRings,this.owmBorderHeights,this.owmChurchIds);",
    true,
  )
    .replace(
      extrusions,
      '$1const owmDetailed=$3.id!=="owm-turn-arrow"&&$2.map.getLayer("owm-canopy");if(owmDetailed&&!owmReady)continue;const owmPhoto=owmColour($2,$3,$4,$5);$6,!1,owmPhoto||owmExtrusion($3,owmDetailed))$7($8||owmPhoto)$9',
    )
    .replace(lines, "$1const owm=owmReady?owmSurface($2,$3):void 0;$4,!1,owm)")
    .replace(fills, '$1const owm=owmReady?owmSurface($2,$3):void 0;$4,!1,$5==="fill"?owm:void 0)');

  const streets = program(
    variants,
    "line",
    "vec2 v_street",
    (v) => inject(v, "float halfwidth=width/2.0;", part("streetVertex")),
    (f) => inject(f, "fragColor=color*(alpha*opacity);", part("streetFragment")),
  );
  const surfaces = program(
    streets,
    "fill",
    "vec3 v_surface",
    (v) =>
      inject(v, "gl_Position=projectTile(a_pos+u_fill_translate,a_pos);", part("surfaceVertex")),
    (f) => inject(f, "fragColor=color*opacity;", part("surfaceFragment")),
  );
  const buildings = program(
    surfaces,
    "fillExtrusion",
    "vec4 v_facade",
    (v) => {
      const centroid = "#ifdef TERRAIN3D\nlayout(location=2) in vec2 a_centroid;";
      if (!v.includes(centroid)) changed("a_centroid");
      const source = v.replace(
        centroid,
        "#ifdef OWM_PHOTO\nuniform sampler2D u_owm_ground;\n#endif\n#if defined(TERRAIN3D) || defined(OWM_PHOTO)\nlayout(location=2) in vec2 a_centroid;",
      );
      const trees = inject(source, "vec3 normal=vec3(a_normal_ed.xyz);", part("canopyVertex"));
      const heights = inject(trees, "float elevation=", part("eaves"), true);
      const structure = inject(heights, "vec2 posInTile=", part("structureHeight"), true);
      // Keep the 3D arrow's own depth ordering within the nearest part of the
      // depth range. A bridge deck or wall around the bend mustn't hide the tip.
      return inject(
        structure,
        "float colorvalue=",
        "\n#ifdef OWM_TURN\ngl_Position.z = .05 * gl_Position.z - .94 * gl_Position.w;\n#endif\n" +
          part("structureVertex") +
          part("facadeVertex"),
        true,
      );
    },
    (f) =>
      inject(
        f,
        "fragColor=v_color;",
        part("structureFragment") + part("canopyFragment") + part("facadeFragment"),
      ),
  );
  return `import { registerShader as owmRegister, shaded as owmReady } from "/src/map/shading.ts";\n${buildings}\nconst owmSurface=${surfaceProgram},owmExtrusion=${extrusionProgram},owmColour=${roofColour},owmQueryHeights=${queryHeights};\n`;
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
