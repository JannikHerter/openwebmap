// A unit is one CSS pixel at z18. Follow the road for the centre stripe
// using the distance MapLibre already stores for its dashed lines.
export const streetVertex = `
#ifdef OWM_DECK
  // The same Mercator scale as unit() in the tile worker.
  float latitudeScale = cosh(6.2831853 * (u_projection_tile_mercator_coords.y - .5));
  halfwidth *= latitudeScale * u_ratio / (40075016.7 * u_projection_tile_mercator_coords.z);
#endif
#if defined(OWM_CURB) || defined(OWM_MAIN) || defined(OWM_STREET)
  float unit = 134217728. * u_projection_tile_mercator_coords.z;
  float zoomScale = u_ratio / unit;
  v_street = vec2(v_linesofar * unit / 19., smoothstep(.10,.36,zoomScale));
  halfwidth *= 1. + v_street.y * clamp(2.24*zoomScale - 1.,.96,12.);
#endif
`;

export const streetFragment = `
#if defined(OWM_CURB) || defined(OWM_MAIN) || defined(OWM_STREET)
  bool dark = color.r < .59;
  #ifdef OWM_CURB
     vec3 road = dark ? vec3(.14,.20,.25) : vec3(.89,.87,.82);
  #else
     #ifdef OWM_MAIN
        vec3 road = dark ? vec3(.29,.37,.45) : vec3(.51,.58,.64);
        float px = max(.001, fwidth(v_street.x));
        float dash = clamp((.27-abs(fract(v_street.x)-.5))/px+.5, 0., 1.);
        float center = 1.-smoothstep(.0, max(.6, v_width2.s*.074),dist);
        road = mix(road, vec3(1.,.98,.89), center*dash*(1.-smoothstep(.16,.53,px)));
     #else
        vec3 road = dark ? vec3(.27,.32,.38) : vec3(.69,.70,.70);
     #endif
     float edge = length(v_normal);
     road *= 1. - .11*smoothstep(.74,.97,edge);
     #ifdef OWM_MAIN
        float marking = 1. - smoothstep(.0,.06,abs(edge - .84));
        road += vec3(.18,.17,.15) * marking * smoothstep(5.,15., v_width2.x);
     #endif
  #endif
  fragColor.rgb = mix(fragColor.rgb, road * fragColor.a, v_street.y);
#endif
`;
