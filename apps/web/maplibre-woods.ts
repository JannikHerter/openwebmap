import { driveFocus } from "./maplibre-facades.ts";
import type { Bucket, Point } from "./maplibre-roofs.ts";

export interface Paths {
  roads?: {
    length: number;
    extent: number;
    feature(i: number): {
      properties: { is_tunnel?: boolean; is_bridge?: boolean; kind?: string; kind_detail?: string };
      pointsArray?: Point[][];
      loadGeometry(): Point[][];
    };
  };
  buildings?: Paths["roads"];
  clear?: Uint8Array;
}

/** Rasterize the streets once per tile for the canopy or the tracks.
 * The track mask extends beyond tile edges to cover wide bends. */
export function clearPaths(paths: Paths, size: number, margin = 0) {
  const mask = new Uint8Array(size * size);
  const roads = paths.roads;
  // In a street tile the building rings are already clipped and decoded.
  // Exclude the whole bounding box, even the shadow next to an eave.
  const buildings = paths.buildings;
  if (buildings && size <= 64) {
    const unit = size / buildings.extent;
    for (let i = 0; i < buildings.length; i++) {
      const f = buildings.feature(i);
      if (f.properties.kind !== "building") continue;
      const ring = f.pointsArray?.[0];
      if (!ring) continue;
      let minX = size,
        minY = size,
        maxX = 0,
        maxY = 0;
      for (const p of ring) {
        minX = Math.min(minX, p.x * unit);
        minY = Math.min(minY, p.y * unit);
        maxX = Math.max(maxX, p.x * unit);
        maxY = Math.max(maxY, p.y * unit);
      }
      const left = Math.max(0, Math.floor(minX - 0.35)),
        right = Math.min(size, Math.ceil(maxX + 0.35));
      for (let y = Math.max(0, Math.floor(minY - 0.35)); y < Math.min(size, maxY + 0.35); y++)
        mask.fill(2, y * size + left, y * size + right);
    }
  }
  if (!roads) return mask;
  const scale = (size - 2 * margin) / roads.extent;
  for (let i = 0; i < roads.length; i++) {
    const feature = roads.feature(i);
    const { is_tunnel, is_bridge, kind, kind_detail } = feature.properties;
    if (is_tunnel) continue;
    const major = kind === "highway" || kind === "major_road";
    // Station corridors and steps can lie under the ballast. Only streets
    // and overpasses interrupt the track.
    if (margin && !major && kind !== "minor_road") {
      const street =
        kind_detail === "living_street" || kind_detail === "pedestrian" || kind_detail === "busway";
      if (!street && !(kind === "path" && is_bridge)) continue;
    }
    const pad = major ? (margin ? 3 : 2) : 1;
    // At street zoom MapLibre has already decoded and clipped the line.
    for (const line of feature.pointsArray ?? feature.loadGeometry()) {
      for (let j = 1; j < line.length; j++) {
        let a = line[j - 1] as Point,
          b = line[j] as Point;
        // Fill the span crossed in each grid row. Sampling from a clipped
        // endpoint would move the gaps when the tile splits on zoom.
        if (b.y < a.y) [a, b] = [b, a];
        const last = Math.floor(b.y * scale);
        const slope = b.y === a.y ? 0 : (b.x - a.x) / (b.y - a.y);
        let x = Math.floor(a.x * scale);
        for (let y = Math.floor(a.y * scale); y <= last; y++) {
          const to = Math.floor(
            y === last ? b.x * scale : a.x * scale + (y + 1 - a.y * scale) * slope,
          );
          const start = Math.max(0, margin + Math.min(x, to) - pad),
            end = Math.min(size, margin + Math.max(x, to) + pad + 1);
          x = to;
          if (end <= start) continue;
          for (
            let row = Math.max(0, margin + y - pad);
            row <= Math.min(margin + y + pad, size - 1);
            row++
          ) {
            // At a crossing a street below cannot cancel a bridge.
            const offset = row * size;
            if (margin && !is_bridge) {
              for (let k = offset + start; k < offset + end; k++) mask[k] ||= 1;
            } else mask.fill(margin ? 2 : 1, offset + start, offset + end);
          }
        }
      }
    }
  }
  return mask;
}

/**
 * Put two triangles at each crown, in the same worker and vertex format as the houses.
 * These are a texture for mapped woodland, not observations of single trees. Scan short
 * rows across all rings together so that clearings in a forest stay clear.
 */
export function canopy(
  bucket: Bucket,
  center: Point & { sampleCount: number },
  tile: Point & { z: number },
  feature: { properties: { kind?: string } },
  polygon: Point[][],
  paths: Paths | undefined,
) {
  center.sampleCount = 1;
  const { kind } = feature.properties;
  const scrub = kind === "scrub";
  const garden = !scrub && kind !== "forest" && kind !== "wood";
  const park = garden && kind !== "residential";
  if (tile.z < 15 || (scrub && tile.z < 16) || (garden && tile.z < 17)) return true;
  // In the z15 grid a cell spans 128 tile units for a tree and 64 for scrub.
  // Both share one path mask at 32 units per sample (at most 256² bytes).
  const step = (scrub || garden ? 64 : 128) * 2 ** (tile.z - 15);
  const cols = 8192 / step;
  const size = cols * (scrub || garden ? 2 : 4);
  const ox = tile.x * cols;
  const oy = tile.y * cols * 4;
  const rows: (number[] | undefined)[] = [];
  let first = Infinity;
  for (const ring of polygon) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1] as Point,
        b = ring[i] as Point;
      const top = Math.max(0, Math.min(a.y, b.y));
      const bottom = Math.min(8192, Math.max(a.y, b.y));
      for (let j = Math.ceil((4 * top) / step - 0.5); j < (4 * bottom) / step - 0.5; j++) {
        const y = ((j + 0.5) * step) / 4;
        first = Math.min(first, j);
        const row = rows[j] ?? [];
        row.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
        rows[j] = row;
      }
    }
  }
  const { layoutVertexArray: vertices, indexArray: triangles } = bucket;
  for (let j = first; j < rows.length; j++) {
    const xs = rows[j];
    if (!xs) continue;
    if (xs.length > 2) xs.sort((a, b) => a - b);
    const y = ((j + 0.5) * step) / 4;
    for (let i = 1; i < xs.length; i += 2) {
      const a = xs[i - 1] as number;
      const b = xs[i] as number;
      const start = Math.max(0, Math.min(a, b));
      const end = Math.min(8192, Math.max(a, b));
      for (let col = Math.floor(ox + start / step); col < ox + end / step; col++) {
        // One of four rows per cell. Hash in world space so the trees keep their
        // places when MapLibre overzooms a tile, and skip its duplicate buffer.
        let seed = Math.imul(col, 1597334677) ^ Math.imul((oy + j) >> 2, 3812015801);
        seed = Math.imul(seed ^ (seed >>> 16), 2246822507);
        seed ^= seed >>> 13;
        if ((seed & 3) !== ((oy + j) & 3) || (tile.z === 15 && (seed & 24) !== 0)) continue;
        const x = (col - ox + Math.floor(8 + ((seed >>> 8) & 127) * 0.875) / 128) * step;
        if (x < start || x >= end) continue;
        if (paths && (paths.roads || garden)) {
          paths.clear ??= clearPaths(paths, size);
          const k = Math.floor((y * size) / 8192) * size + Math.floor((x * size) / 8192);
          // A road (1) clears every kind of tree. A building or a garden
          // candidate (2) only clears other photo candidates. Park, residential
          // and garden polygons often overlap. Keep the woodland grid stable.
          if (paths.clear[k] === 1 || (garden && paths.clear[k])) continue;
          if (garden) paths.clear[k] = 2;
        }
        const r = (step * (40 + ((seed >>> 16) & 31))) / 128;
        // Pack a camera-facing quad into the extrusion format: the signs of
        // normal.xy select its corner, magnitude is the radius, normal.z carries
        // rise and species, and the edge distance varies the colour and shape.
        const s = bucket.segments.prepareSegment(4, vertices, triangles);
        const v = s.vertexLength;
        const h = (park ? 300 : garden ? 200 : 0) + (scrub ? -1 : 1) * (99 + ((seed >>> 24) & 63));
        const shade = (seed >>> 3) & 1023;
        vertices.emplaceBack(x, y, -r, -r, h, shade);
        vertices.emplaceBack(x, y, r, -r, h, shade);
        vertices.emplaceBack(x, y, -r, r, h, shade);
        vertices.emplaceBack(x, y, r, r, h, shade);
        triangles.emplaceBack(v, v + 1, v + 2);
        triangles.emplaceBack(v + 2, v + 1, v + 3);
        s.vertexLength += 4;
        s.primitiveLength += 2;
      }
    }
  }
  return true;
}

// Other extrusions use z normals of 0 or 16384. One uniform tree colour
// keeps a separate colour buffer out of the upload, even for mixed woods.
export const canopyVertex = `
#ifdef GLOBE
    mat4 matrix = u_projection_fallback_matrix;
#else
    mat4 matrix = u_projection_matrix;
#endif
    vec2 east = vec2(matrix[0].x, matrix[1].x);
#ifdef OWM_PHOTO
    // At z17 a photo spans 512 screen pixels at the camera centre.
    // Bring in the survey gently where the first detailed meshes appear.
    float photoPixels = length(east) * u_units_to_pixels.x /
        (OWM_PHOTO * u_projection_tile_mercator_coords.z * u_camera_to_center_distance);
    float survey = smoothstep(512., 608., photoPixels);
#endif
#ifdef HAS_UNIFORM_u_height
    v_facade = vec4(0.);
    // A residential area is not a forest. Keep candidates only where a
    // dark green patch stands out in the aerial colours, never on a roof.
    bool garden = normal.z >= 299. && normal.z <= 462.;
    if (garden) {
        gl_Position=vec4(0.,0.,2.,1.);
        #ifdef OWM_PHOTO
            vec2 uv = fract(u_projection_tile_mercator_coords.xy * OWM_PHOTO)
                + a_pos * (OWM_PHOTO * u_projection_tile_mercator_coords.z);
            vec4 leafColour = textureLod(u_owm_ground,uv,0.);
            float local = textureLod(u_owm_ground,uv,2.).g;
            bool park = normal.z >= 399.;
            // Even in a leaf-off survey a park has darker crowns among its lawns.
            if (leafColour.a < .99 || leafColour.g < .19 || leafColour.g > local - .022) return;
            if (park) {
                if (leafColour.g - leafColour.r < -.032 || leafColour.g - leafColour.b < .012 || leafColour.g > .53) return;
            } else if (leafColour.g - leafColour.r < .032 || leafColour.g < leafColour.b || leafColour.g > .56) return;
            normal.z -= park ? 300. : 200.;
            normal.xy *= park ? 1.45 : 1.14;
        #else
            return;
        #endif
    }
    if (abs(normal.z) >= 99. && abs(normal.z) <= 162.) {
        vec2 side = sign(normal.xy);
        float seed = float(a_normal_ed.w) / 1024.0;
        if(garden) seed *= .73;
        float ele = get_elevation(a_pos);
        gl_Position = matrix * vec4(a_pos, ele, 1.);
        ${driveFocus}
        float radius = length(east) * abs(normal.x);
        #ifdef OWM_PHOTO
        if (garden) radius *= survey;
        #endif
        float light = dot(normalize(east), normalize(u_lightpos.xy));
        float rise = normal.z * .01 * max(.001, sin(u_pitch));
        bool bush = rise < 0.;
        float px = length(east) * u_units_to_pixels.x / (gl_Position.w * 2097152. * u_projection_tile_mercator_coords.z);
        float dense = smoothstep(10., 17., px);
        bool distant = !bush && (a_normal_ed.w & 3) == 0;
        radius *= distant ? smoothstep(4., 9., px) * (1.55 - .55*dense) : dense;
        rise = bush ? -.40*rise : rise;
        vec2 uv = vec2(side.x * 1.14, side.y > 0. ? rise + 1.14 : min(-.48, rise - .98));
        gl_Position.xy += radius * vec2(uv.x, u_aspect_ratio * uv.y);
        v_facade = vec4(uv, bush ? -rise : rise, seed);
        float shade = fract(seed*37.6);
        vec3 hue = mix(vec3(.64,.82,1.04), vec3(1.19,1.08,.84), shade);
        float haze = smoothstep(1.,3.8,gl_Position.w / u_camera_to_center_distance);
        vec3 tint = bush ? (color.r<.25?vec3(.21,.33,.26):vec3(.59,.72,.34)) : color.rgb;
        vec3 leaf = tint * hue * (.87 + .29*seed);
        v_color = vec4(mix(leaf,color.r<.25?vec3(.11,.17,.23):vec3(.68,.77,.77),haze*.7),light);
        return;
    }
#endif
`;

export const canopyFragment = `
#ifdef HAS_UNIFORM_u_height
    if (v_facade.z == 0.) return;
    bool bush = v_facade.z < 0.0;
    vec2 p = v_facade.xy - vec2(.0,abs(v_facade.z));
    float seed = v_facade.w;

    float pixel = max(.0001, fwidth(p.x));
    float detail = 1.-smoothstep(.028,.114,pixel);
    float shape = fract(seed*13.7);
    bool pine = !bush && seed > .74;
    vec2 sun = vec2(v_color.a*.80,.84);
    vec2 q;
    float a;
    if (pine) {
        float down = 1.08 - p.y;
        float sag = .19 * abs(p.x) + .048 * p.x;
        float y = down - sag;
        float tier = clamp(floor(y * 2.45),0.,3.);
        float width = max(.01,(y - tier * .245) * (.55 + .22 * shape));
        q = vec2(p.x / width, 1.-(y*2.45-tier));
        a = max(abs(q.x),max(1.-down,y*.55));
    } else {
        // Several overlapping balls, moved and stretched by the seed.
        p.y *= bush ? 1.56 : 1.03;
        p.x *= 1.03 + .71 * smoothstep(.49,.74,seed);
        p.x += (.14 - .28 * shape) * p.y;
        float side = sign(p.x);
        vec2 d = vec2(abs(p.x) - .41, p.y + .09 + side*(shape-.5)*.51);
        q = d * vec2(side,1.) / (.49 + .11*shape);
        vec2 top = (p - vec2(.22 * (shape-.5),.40-.17*shape))*1.74;
        vec2 low = (p + vec2(.11*(shape-.5),.32))*1.81;
        if(dot(top,top)<dot(q,q)) q=top;
        if(dot(low,low)<dot(q,q)) q=low;
        a = dot(q,q);
    }
    // Small leaf clusters break up the silhouette in close views. They stay
    // fixed on the crown and fade to the simpler shape in the distance.
    float leaves = .0;
    if (detail > 0.) {
        highp vec2 cell = mat2(11.,6.,-7.,12.) * p * (.68+.4*shape) + seed*37.;
        cell.x += .5 * mod(floor(cell.y),2.);
        highp vec3 h = fract(floor(cell).xyx * vec3(.1031,.103,.0973));
        h += dot(h,h.yzx+33.33);
        vec2 j = fract((h.xx+h.yz)*h.zy);
        vec2 d = fract(cell) - .5 - (j-.5)*.32;
        leaves = max(.0,1.-dot(d,d)*5.7) * (j.x -.40 + d.y);
        a += detail * (pine ? .024 : .09) * (j.y - .4 - leaves);
    }
    float alpha = min(1.,(.97-a)/(pixel*1.6)+.5);
    if (alpha<=0.) {
        vec2 s = (v_facade.xy + vec2(.32*v_color.a,0.)) * vec2(1.28,2.52);
        float coverage = 1.-smoothstep(.0,1.08,dot(s,s));
        float trunk = abs(v_facade.x) / (.061 - .033 * clamp(v_facade.y,0.,1.));
        if(!bush && p.y<-.3 && v_facade.y>=-.035 && trunk<1.) {
            fragColor=vec4(vec3(.39,.30,.20) * (v_color.r+.49-.24*trunk),1.);
        } else if(coverage > .0){
            float shadow = coverage*.38;
            fragColor=vec4(vec3(.055,.105,.083)*shadow,shadow);
        } else discard;
    } else {
        float light = .81 + .16*p.y + .11*dot(p,sun) + .17*dot(q,sun) + .19*sqrt(max(0.,1.0-a));
        light += .085 * step(.37,dot(q,sun)) - .08 * step(.67,a);
        if(pine)light = .79 + .18*p.y + .20*dot(q,sun) - .15*abs(q.x);
        light += detail * .23 * leaves;
        fragColor = vec4(v_color.rgb * light * alpha,alpha);
    }
#endif
`;
