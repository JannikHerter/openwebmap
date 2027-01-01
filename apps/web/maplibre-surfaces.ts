// Put the origin on a z12 grid so neighbouring tiles (including overzoomed
// ones) agree on the patterns without losing precision far from Greenwich.
export const surfaceVertex = `
#if defined(OWM_WATER) || defined(OWM_GRASS) || defined(OWM_ROWS) || defined(OWM_GROUND)
    highp vec2 origin = fract(u_projection_tile_mercator_coords.xy * 4096.) * 1024.;
    v_surface = vec3(origin + a_pos * (4194304. * u_projection_tile_mercator_coords.z),
                   gl_Position.w / u_camera_to_center_distance);
#endif
`;

// Fixed in map space. Fade the ripples before they become subpixel, and pick
// up the colour of the sky at a grazing angle. No textures or animation loop.
export const surfaceFragment = `
#ifdef OWM_WATER
    highp vec2 pos = v_surface.xy;
    float reflection = smoothstep(.6, 2.4, v_surface.z);
    vec3 sky = color.r < .20 ? vec3(.16,.29,.45) : vec3(.77,.89,.95);
    fragColor.rgb = mix(fragColor.rgb, sky, .46 * reflection);
    highp vec2 grid = mat2(1.5,.5,-.5,1.5) * pos;
    float detail = 1. - smoothstep(.22, .65, length(dFdy(grid)));
    vec2 across = normalize(dFdx(grid));
    if (detail > 0.) {
        // Stagger the cells to break up regular rows along the banks.
        grid.x += fract(floor(grid.y) * .4140625);
        highp vec3 p = fract(mod(floor(grid).xyx, 512.) * vec3(.1031,.103,.0973));
        p += dot(p,p.yzx+33.33);
        highp vec2 seed = fract((p.xx+p.yz)*p.zy);
        vec2 d = fract(grid) - .5 - (seed-.5)*.43;
        d = vec2(dot(across,d), dot(vec2(-across.y,across.x),d));
        float ripple = max(0., 1.-dot(d*d, vec2(6. + 13.*seed.y,141.)));
        float value = mix(-.08, .25, seed.x) + .39 * step(.93,seed.x);
        fragColor.rgb += ripple * detail * value * (color.r < .20 ? .35 : .74);
    }
#elif defined(OWM_GRASS) || defined(OWM_ROWS) || defined(OWM_GROUND)
    highp vec2 pos = v_surface.xy;
    highp vec2 grid = mat2(.5,.25,-.25,.5) * pos;
    float px = length(fwidth(pos));
    if (px >= 3.) return;
    vec3 fold = abs(fract(vec3(grid * .0625, (grid.x+grid.y)*.125)) - .5);
    float shade = dot(fold,vec3(.7,.5,.3)) - .375;
    float fade = 1.-smoothstep(.20, .62, px);
    #ifdef OWM_GROUND
        // A mottled surface even without photos. Neutral in residential areas:
        // unclassified land could be a lawn, a courtyard or bare soil.
        highp vec2 cell = grid * 24.;
        highp vec3 p = fract(mod(floor(cell).xyx,256.) * vec3(.1031,.103,.0973));
        p += dot(p,p.yzx+33.33);
        vec2 fleck = fract(cell)-.5;
        float grain = (fract((p.x+p.y)*p.z)-.5)*max(0.,1.-4.*dot(fleck,fleck));
        float slope = dot(abs(fract(pos*.0078125)-.5)-.25,vec2(.65,.35));
        float rows = abs(fract(grid.x*2. + .19*sin(grid.y*.19634954) + .36*sin(grid.y*.04908739))-.5)-.25;
        float grass = 1.-smoothstep(.026,.079,px);
        float wash = 1.-smoothstep(.24,1.3,px);
        bool night = color.r < .3;
        bool soil = night ? color.r < .125 : color.r > .94;
        vec3 base = soil ? vec3(.811,.827,.617) : vec3(.797,.817,.694);
        base += (.043*shade+.155*slope+.068*grain*grass)*vec3(.87,.86,1.);
        if (soil) base += rows*.046*fade;
        fragColor.rgb = mix(fragColor.rgb,night ? base*vec3(.142,.17,.22) : base,wash*opacity);
    #elif defined(OWM_ROWS)
        highp float phase = grid.x*3. + .22 * sin(grid.y*.19634954) + .4 * sin(grid.y*.04908739);
        float rows = abs(fract(phase) - .5) - .25;
        vec3 field = vec3(.916,.898,.728) + (.106*rows*fade + .24*shade)*vec3(.86,.64,1.);
        fragColor.rgb = mix(fragColor.rgb, color.r < .3 ? field*.165 : field, (1.-smoothstep(.5,3.,px))*.90*opacity);
    #else
        // The small tufts are invisible on distant tiles.
        highp vec2 cell = grid * 9.;
        highp vec3 p = fract(mod(floor(cell).xyx, 256.) * vec3(.1031,.103,.0973));
        p += dot(p,p.yzx+33.33);
        vec2 seed = fract((p.xx+p.yz)*p.zy);
        vec2 tuft = fract(cell) - .5 - (seed-.5)*.49;
        float grass = max(0.,1. - dot(tuft*tuft,vec2(27.,148.)));
        fragColor.rgb *= 1. + (.11*shade+(.38*seed.x-.25)*grass*fade)*(1.-smoothstep(.5,3.,px));
    #endif
#endif
`;
