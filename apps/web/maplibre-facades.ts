// MapLibre adds a terrain offset before projecting the vertex. Set the eaves
// relative to that same offset, leaving the ridge at the mapped height. In a
// translucent view (navigation or aerial) collapse the roof to its stock plane.
export const eaves = `
#ifndef HAS_UNIFORM_u_height
    bool pitched = normal.z < 0.;
    // Stock edge distances run up to 32768, which wraps to -32768.
    int code = pitched ? -a_normal_ed.z : a_normal_ed.w < 0 && a_normal_ed.w > -32768 ? -a_normal_ed.w : 0;
    int face = code & 7;
    int material = (code >> 3) & 3;
    bool utility = material == 1;
    bool timber = utility && (code & 128) == 0;
    bool stone = material >= 2;
    bool spire = material == 3;
    bool dome = (code & 1024) != 0;
    bool landmark = (code & 2048) != 0;
    bool lantern = (code & 512) != 0;
    float climb = face == 3 || face == 6 ? 1. : float(a_normal_ed.w >> 10) / 31.;
    if (pitched) {
        if (u_opacity == 1.0 && gradient_height > 0.) {
            float ridge = (code & 256) != 0 ? gradient_height * .69 : gradient_height;
            float span = max(0.,ridge-gradient_base);
            float drop = dome ? min(span*.78,gradient_height*.52) : spire ? min(span*.78,gradient_height*.42)
                : (code & 64) != 0 ? min(3.25,span*.22)
                : (code & 32) != 0 ? min(.64,span*.125)
                : min(stone ? 11. : 4.3,span * (stone ? .42 : .375));
            height = height_terrain3d_offset + (lantern ? gradient_height * (.59+.41*climb)
                : ridge - drop * (face == 1 ? 1. : 1.-climb));
        }
        if (face == 1) normal.z = 0.;
        else if (u_opacity < 1.) normal = vec3(0., 0., 16384.);
    }
#endif
`;

// One high-precision varying for walls and roofs. Wall coordinates count bays
// along the wall and storeys down from the eaves (terrain extends walls 10 m
// below ground). Negative z values select roof faces and non-residential bays.
export const facadeVertex = `
#ifndef HAS_UNIFORM_u_height
    v_facade = vec4(0.);
    if (u_opacity == 1.) {
        bool night = color.r < .5;
        float tower = gradient_base > 0. || stone ? 0. : smoothstep(40., 105., gradient_height);
        float lit = smoothstep(-.88, .92, dot(normal.xy / 16384., u_lightpos.xy));
        float haze = smoothstep(1., 3.8, gl_Position.w / u_camera_to_center_distance);
        vec2 tile = fract(u_projection_tile_mercator_coords.xy * 32768.) * 256.;
        vec2 pos = tile + a_pos * (8388608. * u_projection_tile_mercator_coords.z);
        // Sites with an ordinary footprint still use MapLibre's triangles.
        // Match the metal seams to the direction of the longest wall.
        if (code == 4099 || code >= 8192) {
            pos = fract(u_projection_tile_mercator_coords.xy * 2048.) * 4096.
                + a_pos * (8388608. * u_projection_tile_mercator_coords.z);
            bool tank = code == 4099;
            bool boat = code >= 10240;
            float angle = float(code & 2047)*.00153398079;
            vec2 dir = vec2(cos(angle),sin(angle));
            float across = abs(normal.x - t) > abs(normal.y) ? pos.y : pos.x;
            if (normal.z > 0.) {
                vec2 uv = vec2(dot(pos,dir),dot(pos,vec2(-dir.y,dir)));
                v_facade = vec4(uv,tank ? -35. : -38.,1.);
            } else {
                float v = (height-elevation)/max(.1,gradient_height-gradient_base);
                v_facade = vec4(across,v,tank ? -34. : boat ? -36. : -37.,.51+.55*lit);
            }
            v_color = vec4(haze,night ? 1. : 0.,0.,1.);
            return;
        }
        if (code == 4096 || code == 4098 || code == 4100) {
            if (normal.z > 0.) {
                v_facade = vec4(pos,code == 4100 ? -46. : -21.,1.);
            } else {
                float across = abs(normal.x - t) > abs(normal.y) ? pos.y : pos.x;
                float span = max(.1,gradient_height-gradient_base);
                float floors = code == 4098 ? max(1.,floor(.5+span/3.5)) : 1.;
                v_facade = vec4(across * (code == 4100 ? .25 : .53),(height-elevation)*floors/span,
                    code == 4100 ? -45. : code == 4098 ? -33. : -19., .53+.56*lit);
            }
            v_color = vec4(haze,night ? 1. : 0.,0.,1.);
            return;
        }
        float seed = pitched ? float(a_normal_ed.w & 1023)/1024. : fract(gradient_height*.273+.2);
        float weight = night ? haze-1. : 1.-haze;
        vec3 surface;
        float warmth = stone ? 0. : 1. - step(timber ? .6 : .81, seed);
        if (dome) warmth = .89;
        float value = dome ? .64 : seed;
        #ifdef OWM_PHOTO
        // A complete roof crossing a tile edge is present in both tiles.
        // Prefer the copy that can sample the real centre. Keep the second
        // just behind it in case the first tile is still loading or offscreen.
        if (pitched && (any(lessThan(a_centroid,vec2(0.))) || any(greaterThanEqual(a_centroid,vec2(8192.)))))
            gl_Position.z += .000004 * gl_Position.w;
        // Sample only roof vertices, always at the same spot on a building.
        // Look for red above *both* green and blue, so grass and sand are not tile.
        if (!spire && (face == 2 || face == 3)) {
            vec2 centre = fract(u_projection_tile_mercator_coords.xy * OWM_PHOTO)
                + a_centroid * (OWM_PHOTO * u_projection_tile_mercator_coords.z);
            vec4 sampleColour = textureLod(u_owm_ground, centre, 0.);
            if (sampleColour.a > .95) {
                vec3 rgb = sampleColour.rgb;
                float red = min(rgb.r-rgb.g, .77*(rgb.r-rgb.b));
                warmth = smoothstep(.005,.069,red);
                value = mix(seed, smoothstep(.18,.63,dot(rgb,vec3(.25,.5,.25))),.79);
            }
        }
        #endif
        if (face == 2 || face == 3) {
            vec3 clay = mix(vec3(.48,.215,.15), vec3(.775,.417,.312), value);
            vec3 slate = mix(vec3(.235,.28,.31), vec3(.51,.55,.57), value);
            if (stone) slate = mix(vec3(.20,.29,.31),vec3(.39,.46,.48),seed);
            surface = mix(slate,clay,warmth);
            surface *= .76 + .47*lit;
            if (night) surface = surface * vec3(.18,.25,.39) + vec3(.01,.04,.09);
            vec2 slope = normalize(normal.xy);
            v_facade = dome ? vec4(seed,climb,-8.,weight)
                : vec4(dot(pos,vec2(slope.y,-slope.x)), dot(pos,slope), spire ? -6. : -1., climb);
        } else if (normal.z > 0.) {
            surface = mix(vec3(.475,.51,.53), vec3(.70,.685,.635),value);
            surface = stone ? vec3(.34,.38,.38) : mix(surface,vec3(.71,.8,.85),tower);
            if (night) surface = mix(vec3(.16,.21,.28), vec3(.23,.32,.45),tower);
        } else {
            vec3 light = mix(vec3(.99,.946,.862),vec3(.77,.88,.94),tower);
            vec3 shade = mix(vec3(.59,.62,.65),vec3(.34,.49,.61),tower);
            surface = mix(shade,light,lit);
            surface *= mix(vec3(.92,.97,1.04),vec3(1.04,.89,.76),fract(seed*3.1)*(1.-tower));
            if (timber) surface = mix(vec3(.41,.305,.232),vec3(.76,.675,.57),seed)*(.64+.46*lit);
            if (stone) {
                float weathering = landmark || dome ? .12 : smoothstep(13.,62.,gradient_height);
                surface = mix(vec3(.43,.42,.414),vec3(.84,.77,.66),lit)*(1.-.39*weathering);
            }
            if (night) surface = mix(vec3(.064,.105,.16), vec3(.21,.3,.41),lit);
            surface *= mix(.64,1.04,t);
            if (face >= 4) {
                if (face != 7) v_facade = vec4(face == 6 ? 0. : (face == 4 ? -1. : 1.), climb,
                    utility || stone ? -2.5 : -2., weight);
            } else if (gradient_base == 0. && gradient_height >= 3.5 || utility || stone) {
                float rise = max(.1,height-height_terrain3d_offset-gradient_base);
                float horizontal = abs(normal.x - t) > abs(normal.y) ? pos.y : pos.x;
                if (pitched) horizontal = seed * 16384. + float((a_normal_ed.w >> 10) & 15);
                else if (stone) horizontal *= .5;
                float floors = max(1.,floor(rise/(stone ? 11. : 3.25)+.43));
                bool attic = !pitched && rise >= 11. && rise < 30.;
                bool gate = pitched && (a_normal_ed.w & 16384) != 0;
                float kind = utility ? (gate ? -3.25 : -3.) - (timber ? 0. : .45) : stone ? (landmark || dome ? -4.5 : -4.) : floors+(attic ? .5 : .25*tower);
                v_facade = vec4(horizontal, (height-elevation)*(utility ? 1. : floors)/rise,kind,weight);
                if (lantern) v_facade = vec4(float(a_normal_ed.w & 1),1.-climb*1.63,-4.,weight);
                else if (stone && gate) v_facade = vec4(float((a_normal_ed.w >> 10)&15),
                    (height-elevation)/rise,-7.,weight);
            }
        }
        v_color = vec4(mix(surface, night ? vec3(.16,.24,.38) : vec3(.81,.88,.94),haze*.76),1.);
        return;
    }
#endif
`;

// Only shade details larger than a pixel. No window meshes or
// clock: the illumination of each pane stays fixed as the camera moves.
export const facadeFragment = `
#ifndef HAS_UNIFORM_u_height
    highp vec2 uv = v_facade.xy;
    vec2 pixel = max(fwidth(uv),vec2(.001));
    float detail = 1.-smoothstep(.15,.43,max(pixel.x,pixel.y));
    float kind = v_facade.z;
    if (kind < -7.5) {
        float rib = clamp((.03-min(uv.x,1.-uv.x))/pixel.x+.5,0.,1.);
        float top = smoothstep(.775,.81,uv.y);
        vec3 trim = v_facade.w < 0. ? vec3(.14,.20,.27) : vec3(.87,.84,.77);
        fragColor.rgb = mix(fragColor.rgb,trim,max(rib,top)*detail*.83);
    } else if (kind < -6.5) {
        float x = abs(uv.x-.5);
        float arch = length(vec2(x,min(0.,uv.y-.64)*.69));
        float portal = clamp((.087-arch)/pixel.x+.5,0.,1.);
        float jamb = clamp((.112-arch)/pixel.x+.5,0.,1.);
        vec2 opening = vec2(abs(x-.292),uv.y-.67);
        float light = clamp((.054-max(length(vec2(opening.x,min(0.,opening.y)*.86)),opening.y*.9))/pixel.x+.5,0.,1.);
        float edge = smoothstep(.445,.45,x);
        fragColor.rgb *= 1.+detail*(.16*jamb-.9*portal-.65*light+.11*edge);
    } else if (kind < -5.) {
        float rib = abs(fract(uv.x*2.)-.5);
        fragColor.rgb *= 1.+detail*.27*clamp((.03-rib)/(pixel.x*2.)+.5,0.,1.);
    } else if (kind < -3.8) {
        vec2 d = abs(fract(uv) - vec2(.5,.53));
        float arch = max(d.x, .44*d.y+.52*max(0.,d.x-.07));
        float pane = clamp((.151-arch)/max(pixel.x,pixel.y*.44)+.5,0.,1.);
        float frame = clamp((.032-d.x)/pixel.x+.5,0.,1.);
        float band = clamp((.044-abs(fract(uv.y)-.07))/pixel.y+.5,0.,1.);
        float pier = smoothstep(.40,.47,d.x);
        float cornice = 1.-smoothstep(.0,.026,abs(fract(uv.y)-.135));
        float marble = kind < -4.25 ? .22*pier-.36*cornice : 0.;
        fragColor.rgb *= 1.+detail*(.19*band-.68*pane*(1.-frame)+marble);
    } else if (kind < -2.75) {
        bool garage = kind < -3.4;
        float slat = abs(fract(uv.x*19.)-.5);
        float plinth = smoothstep(.83,.88,uv.y);
        float shade = .24*plinth-.29*clamp((.08-slat)/(pixel.x*19.)+.5,0.,1.)-.36*(1.-smoothstep(.0,.13,uv.y));
        if (garage) shade = -.18*plinth-.26*(1.-smoothstep(.0,.13,uv.y));
        if (kind < (garage ? -3.55 : -3.1)) {
            vec2 d = abs(fract(uv)-vec2(.5,.60));
            vec2 panel = clamp((vec2(.328,.41)-d)/pixel+.5,0.,1.);
            float rail = max(clamp((.017-d.x)/pixel.x+.5,0.,1.),clamp((.04-abs(d.y-.325))/pixel.y+.5,0.,1.));
            float joint = clamp((.03-abs(d.x-.32))/pixel.x+.5,0.,1.);
            shade += panel.x*panel.y*(-.42+.35*rail-.15*plinth)+.28*joint*panel.y;
        }
        fragColor.rgb *= 1.+abs(v_facade.w)*detail*shade;
    } else if (kind < -1.5) {
        vec2 opening = clamp((vec2(.087,.15)-abs(uv-vec2(0.,.31)))/pixel+.5,0.,1.);
        float edge = 1.-smoothstep(.0,.09,1.-uv.y-abs(uv.x));
        fragColor.rgb *= 1.-.23*edge;
        if(kind > -2.25) fragColor.rgb = mix(fragColor.rgb,v_facade.w < 0. ? vec3(.90,.73,.47) : vec3(.20,.29,.36),detail*opening.x*opening.y);
    } else if (kind < 0. && detail > 0.) {
        vec2 joint = abs(fract(uv*vec2(13.,8.))-.5);
        vec2 seam = clamp((.056-joint)/(vec2(13.,8.)*pixel)+.5,0.,1.);
        float ridge = smoothstep(.93,.99,v_facade.w);
        float trim = 1.-smoothstep(0.,.055,v_facade.w);
        fragColor.rgb *= 1.+detail*(.21*ridge-.24*trim-dot(vec2(.115,.225),seam)*(1.-smoothstep(.025,.065,pixel.y)));
    } else if (v_facade.w != 0. && detail > 0.) {
        float floors = floor(kind+.1);
        bool attic = kind-floors > .4;
        float tower = attic ? 0. : (kind-floors)*4.;
        float cap = attic ? clamp((.91-uv.y)/pixel.y+.5,0.,1.) : 0.;
        float style = fract(floor(uv.x/16.)*.618);
        vec2 span = mix(vec2(.156+.086*style,.25-.041*style),vec2(.468,.375),tower)-cap*.043;
        vec2 rel = fract(uv)-vec2(.5,.45);
        vec2 edge = span-abs(rel);
        vec2 pane = clamp(edge/pixel+.5,0.,1.);
        vec2 surround = clamp((edge+.036)/pixel+.5,0.,1.);
        highp vec3 p = fract(mod(floor(uv).xyx,256.)*vec3(.1031,.103,.0973));
        p += dot(p,p.yzx+33.33);
        float light = fract((p.x+p.y)*p.z);
        vec3 glass = mix(vec3(.095,.145,.19),vec3(.65,.78,.85),.37*light+.38*tower-.65*rel.y);
        if (v_facade.w < 0.) glass = mix(vec3(.035,.083,.15),vec3(1.,.77,.43),smoothstep(.68,.97,light));
        float weight = detail*abs(v_facade.w);
        float close = 1.-smoothstep(.043,.115,max(pixel.x,pixel.y));
        vec2 bars = clamp((vec2(.014,.013)-abs(rel+vec2(.0,.073)))/pixel+.5,0.,1.);
        float frame = max(bars.x,bars.y*step(.33,style))*close*(1.-tower);
        float eave = clamp((.09-uv.y)/pixel.y+.5,0.,1.);
        float sill = clamp((.032-abs(rel.y-span.y-.025))/pixel.y+.5,0.,1.)*surround.x;
        float cornice = attic ? clamp((.068-abs(uv.y-.94))/pixel.y,0.,1.) : 0.;
        float base = clamp((uv.y-floors+.11)/pixel.y+.5,0.,1.);
        float reveal = surround.x*surround.y*close;
        vec3 wall = v_color.rgb*(1.+weight*(.28*sill-.34*eave+.21*cornice-.2*base-.26*reveal-cap*vec3(.36,.26,.14)));
        if (style < .24 && floors <= 3.) {
            float shutter = clamp((.162 + edge.x)/pixel.x+.5,0.,1.)*(1.-surround.x)*surround.y;
            wall *= 1. - vec3(.6,.5,.5)*shutter*close*weight;
        }
        if (uv.y <= floors) fragColor.rgb = mix(wall, mix(glass, v_color.rgb*1.1,frame),weight*pane.x*pane.y*.96);
        else fragColor.rgb *= .82;
    }
#endif
`;
