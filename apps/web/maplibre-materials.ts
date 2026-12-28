// Special meshes still use MapLibre's own projection and the terrain texture.
// Follow the ground at each vertex, including on long runs of track.
export const structureHeight = `
    float along = float(a_normal_ed.w)/32.;
    #ifdef HAS_UNIFORM_u_height
    // Platform faces use the regular extrusion triangulation. Use the same
    // elevation sample as the track bed and safety markings at the edge.
    bool deck = a_normal_ed.w <= -8192 && a_normal_ed.w > -10240;
    if ((deck || (a_normal_ed.w <= -4096 && a_normal_ed.w >= -5196)) && (normal.z == 0. || normal.z == 16384.)) {
        vec2 uv = fract(u_projection_tile_mercator_coords.xy * 32768.) * 256.
            + a_pos * (8388608. * u_projection_tile_mercator_coords.z);
        if (deck) {
            float angle = float(-8192-a_normal_ed.w)*.00153398079;
            vec2 dir = vec2(cos(angle),sin(angle));
            uv = vec2(dot(uv,vec2(-dir.y,dir.x)),dot(uv,dir))*3.;
        }
        normal = vec3(t * (deck ? 76. : 76.+float(-4096-a_normal_ed.w)), uv.x*32., (deck?1600.:640.) + (normal.z==0. ? 32. : 52.));
        // The platform carries its lift in cm beyond 4096. An ordinary bridge adds 125 cm.
        if (!deck && a_normal_ed.w < -4096-125) normal.z += 4096.;
        along = uv.y;
    }
    #endif
    bool structure = normal.z >= 512. && normal.z < 8192.;
    if (structure && (gradient_height <= 0. || u_opacity < 1.)) {
        gl_Position = vec4(0.,0.,2.,1.);
        return;
    }
    bool viaduct = structure && normal.z >= 4608.;
    if (viaduct) normal.z -= 4096.;
    #ifdef TERRAIN3D
        // Sample the same grade every 16 DEM texels for the deck, track,
        // platforms and shelters. A separate height at each building centre
        // or every bump in the ground can bury the rails in the masonry.
        bool arcade = !structure && a_normal_ed.w == -4100 && a_normal_ed.z >= 0;
        if (arcade || viaduct) {
            vec2 q = (u_terrain_matrix * vec4(a_pos,0.,1.)).xy * (u_terrain_dim / 16.);
            ivec2 c = ivec2(floor(q)) * 16 + 1, hi = textureSize(u_terrain,0)-1;
            ivec4 p = clamp(ivec4(c,c+16),ivec4(0),hi.xyxy);
            vec2 f = fract(q);
            float grade = mix(mix(ele(p.xy),ele(p.zy),f.x),
                              mix(ele(p.xw),ele(p.zw),f.x),f.y) * u_terrain_exaggeration;
            if (arcade) {
                height = grade + gradient_height - .5;
                elevation = t > 0. ? height : base;
            } else elevation = grade + normal.x * .01;
        } else
    #endif
    if (structure) elevation = get_elevation(a_pos) + normal.x * .01;
`;

export const structureVertex = `
    if (structure) {
        float haze = smoothstep(1.,3.8,gl_Position.w / u_camera_to_center_distance);
        float material = floor((normal.z - 512.) / 64.);
        v_facade = vec4(normal.y / 32., along, -10.-material, mod(normal.z,64.)/52.);
        v_color = vec4(haze, color.r < .35 ? 1. : 0., 0., 1.);
        #if defined(OWM_PHOTO) && defined(HAS_UNIFORM_u_height)
        if(material == 14.) {
            vec2 centre = fract(u_projection_tile_mercator_coords.xy * OWM_PHOTO)
                + a_centroid * (OWM_PHOTO * u_projection_tile_mercator_coords.z);
            vec4 field = textureLod(u_owm_ground,centre,1.);
            if(field.a>.95) v_color.b = field.r-field.g > .063 ? 1. :
                (field.b-field.r>.088 && field.b>field.g ? .5 : 0.);
        }
        #endif
        return;
    }
`;

export const structureFragment = `
    if (v_facade.z < -9.5) {
        highp vec2 uv = v_facade.xy;
        vec2 pixel = max(fwidth(uv),vec2(.0001));
        bool night = v_color.g > .5;
        float material = -10. - v_facade.z;
        float edge = abs(uv.x);
        vec3 surface = vec3(.54,.55,.55);
        if (material < 1.5) {
            float rail = abs(edge-.75);
            bool tram = material > .5;
            if (!tram) {
                highp vec3 p = fract(floor(uv.xyx*12.)*vec3(.1031,.103,.0973));
                p += dot(p,p.yzx+33.33);
                float speck = (fract((p.x+p.y)*p.z)-.5)*(1.-smoothstep(.06,.17,pixel.y));
                float shoulder = smoothstep(1.33,1.82,edge);
                surface = vec3(.47,.45,.43) + .21*speck - .1*shoulder;
                float sleeper = clamp((.204-abs(fract(uv.y*1.6)-.5))/(1.6*pixel.y)+.5,0.,1.);
                sleeper = mix(sleeper,.42,smoothstep(.22,.55,pixel.y));
                float timber = sleeper*clamp((1.28-edge)/pixel.x+.5,0.,1.);
                surface = mix(surface,vec3(.265,.235,.213),timber);
            }
            float tie = clamp((.155-rail)/pixel.x+.5,0.,1.);
            float shine = clamp((.064-rail)/pixel.x+.5,0.,1.);
            surface = mix(surface,vec3(.176,.16,.154),tie);
            surface = mix(surface,vec3(.91,.915,.885),shine);
        } else if (material < 2.5) {
            vec2 grid = abs(fract(uv*vec2(4.,6.))-.5);
            vec2 joint = clamp((.03-grid)/(pixel*vec2(4.,6.))+.5,0.,1.);
            surface = vec3(.665,.653,.62) - .075*max(joint.x,joint.y);
        } else if (material < 3.5) {
            float warning = clamp((.135-abs(uv.x-.523))/pixel.x+.5,0.,1.);
            float kerb = clamp((.17-edge)/pixel.x+.5,0.,1.);
            float joint = clamp((.014-abs(fract(uv.y)-.5))/pixel.y+.5,0.,1.);
            surface = mix(vec3(.595,.577,.546),vec3(.861,.845,.809),kerb)-.14*joint;
            surface = mix(surface,vec3(.993,.958,.804),warning);
        } else if (material < 4.5) {
            float cap = clamp((.145-abs(uv.y))/pixel.y+.5,0.,1.);
            float rib = clamp((.035-abs(fract(uv.x*2.)-.5))/(pixel.x*2.)+.5,0.,1.);
            rib = mix(rib,.07,smoothstep(.15,.43,pixel.x));
            surface = vec3(.505,.539,.556) + .125*rib + .16*cap;
        } else if (material < 6.5) {
            vec2 cell = abs(fract(uv*vec2(.6,.81))-.5);
            vec2 muntin = clamp((.032-cell)/(pixel*vec2(.6,.81))+.5,0.,1.);
            float rib = clamp((.19-abs(fract(uv.x*.12)-.5)/.12)/pixel.x+.5,0.,1.);
            float sky = .5+.5*cos(uv.y*.168);
            surface = mix(vec3(.30,.42,.46),vec3(.64,.764,.80),sky);
            if (night) surface = mix(vec3(.33,.51,.71),vec3(2.63,1.76,.86),.25+.6*sky);
            surface = mix(surface,vec3(.265,.32,.346),.74*max(muntin.x,muntin.y));
            surface = mix(surface,vec3(.86,.875,.89),rib);
        } else if (material < 7.5) {
            surface = mix(vec3(.247,.325,.396),vec3(.82,.85,.85),step(.23,uv.y));
        } else if (material < 8.5) {
            surface = vec3(.47,.52,.56);
        #ifndef HAS_UNIFORM_u_height
        } else if (material > 38.5) {
            float row = uv.y;
            float riser = clamp((.136-abs(fract(row)-.5))/pixel.y+.5,0.,1.);
            float walk = mix(smoothstep(.405,.479,abs(fract(row/12.)-.5)),.116,smoothstep(1.,5.,pixel.y));
            surface = mix(vec3(.185,.36,.457),vec3(.69,.69,.66),walk);
            surface += .015+(.13*fract(row)-.18*riser-.015)*(1.-smoothstep(.22,.62,pixel.y));
        } else if (material > 37.5) {
            float bay = abs(fract(uv.x*.33)-.5);
            surface = mix(vec3(.39,.405,.42),vec3(.76,.735,.68),smoothstep(.405,.44,bay));
            if (uv.y<.33) surface = vec3(.76,.75,.73);
        } else if (material > 36.5) {
            // A painted hull under the narrow band of cabin windows.
            vec2 pane = clamp((vec2(.356,.135)-abs(fract(uv)-vec2(.5,.36)))/pixel+.5,0.,1.);
            surface = mix(vec3(.891,.876,.793),vec3(.14,.245,.31),smoothstep(.597,.628,uv.y));
            surface = mix(surface,vec3(.201,.312,.369),pane.x*pane.y);
            if (uv.y>.78 && uv.y<.85)surface = vec3(.75,.35,.226);
        } else if (material > 35.5) {
            surface=vec3(.39,.375,.362);
        } else if (material > 34.5) {
            // Masonry arch and recessed infill below the railway deck.
            float x=abs(fract(uv.x)-.5);
            float arch=length(vec2(x,max(.61-uv.y,0.)))-.397;
            float px=max(pixel.x,pixel.y);
            float rim=clamp((.045-abs(arch-.021))/px+.5,0.,1.);
            float brick=clamp((.047-abs(fract(uv.y*42.)-.5))/(pixel.y*42.)+.5,0.,1.);
            surface=vec3(.652,.418,.307)-.087*brick + .12*rim;
            float bar=clamp((.025-abs(fract(uv.x*9.)-.5))/(pixel.x*9.)+.5,0.,1.);
            vec3 recess=mix(vec3(.24,.28,.296),vec3(.09,.111,.125),bar);
            recess*=.61+.39*smoothstep(-.17,0.,-arch-.08);
            surface=mix(surface,recess,clamp(-arch/px+.5,0.,1.));
            if(uv.y<.103||uv.y>.951)surface=vec3(.369,.356,.34);
            if(abs(uv.y-.1)<.021)surface+=.281;
        } else if (material > 29.5) {
            // A stone arcade at ground level, smaller openings upstairs.
            vec2 bay = fract(uv);
            float x = abs(bay.x-.5);
            bool ground = uv.y < 1.;
            float wall = ground ? max(length(vec2(x,max(0.,bay.y-.57)))-.245,.061-bay.y)
                : max(x-.159,abs(bay.y-.5)-.271);
            if (uv.y > floor(material+.5)-29.) wall = 1.;
            float px = max(pixel.x,pixel.y);
            float glass = clamp(-wall/px+.5,0.,1.);
            float split = clamp((.021-min(x,abs(bay.y-.57)))/px+.5,0.,1.);
            float cornice = clamp((.044-abs(bay.y-.94))/pixel.y+.5,0.,1.);
            surface = vec3(.901,.826,.687) + .141*cornice;
            surface -= .16*clamp((.057-abs(wall))/px+.5,0.,1.);
            vec3 pane = night ? vec3(3.21,2.1,1.14) : vec3(.171,.238,.29)+.212*bay.y;
            surface = mix(surface,mix(pane,.76*surface,split),glass);
        } else if (material > 28.5) {
            float tiles = clamp((.02-.36*abs(fract(uv.y/.36)-.5))/pixel.y+.5,0.,1.);
            surface = vec3(.632,.336,.25)-.113*tiles;
        } else if (material > 27.5) {
            vec2 cell = abs(fract(uv*vec2(2.,.25))-.5);
            vec2 line = clamp((vec2(.045,.018)-cell)/(pixel*vec2(2.,.25))+.5,0.,1.);
            surface = vec3(.701,.721,.724) - .095*max(line.x,line.y);
            surface *= .95+.065*fract(floor(uv.y*.25)*.37);
        } else if (material > 25.5) {
            // Corrugated siding, clerestory and loading doors.
            bool boat = material < 26.5;
            float corrugation = clamp((.087-abs(fract(uv.x*6.)-.5))/(pixel.x*6.)+.5,0.,1.);
            float bay = abs(fract(uv.x*.201)-.5);
            float column = clamp((.016-bay)/(.201*pixel.x)+.5,0.,1.);
            vec3 siding = boat ? vec3(.38,.451,.48) : vec3(.685,.714,.725);
            surface = siding - .081*corrugation - .22*column;
            float gate = clamp((.172-bay)/(.201*pixel.x)+.5,0.,1.) * smoothstep(.44,.49,uv.y);
            float slat = clamp((.141-abs(fract(uv.y*13.)-.5))/(pixel.y*13.)+.5,0.,1.);
            surface = mix(surface,vec3(.39,.441,.48)-.095*slat,gate);
            if(uv.y<.073 || uv.y>.93)surface*=.59;
            if(uv.y>.183 && uv.y<.342 && bay>.053)
                surface=mix(vec3(.224,.304,.35),vec3(.54,.656,.719),1.-smoothstep(.19,.283,uv.y));
        } else if (material > 24.5) {
            surface=vec3(.833,.842,.85);
        } else if (material > 23.5) {
            float joint=clamp((.02-abs(fract(uv.y*5.)-.5))/(pixel.y*5.)+.5,0.,1.);
            float band=clamp((.019-abs(uv.y-.081))/pixel.y+.5,0.,1.);
            float base=smoothstep(.86,.95,uv.y);
            surface=vec3(.878,.901,.92) - .055*joint - .251*band - .27*base;
            surface+=.118*clamp((.011-abs(uv.y-.067))/pixel.y+.5,0.,1.);
        } else if (material > 22.5) {
            // Ribbon glazing on the upper floors of tall station buildings.
            vec2 pane=abs(fract(uv*vec2(3.,1.))-.5);
            vec2 bar=clamp((vec2(.022,.09)-pane)/(pixel*vec2(3.,1.))+.5,0.,1.);
            vec3 glass=mix(vec3(.214,.304,.351),vec3(.426,.55,.603),smoothstep(.32,.68,fract(uv.x*.073)));
            glass+=.113*fract(floor(uv.x*1.5)*.728);
            surface=mix(glass,vec3(.695,.723,.735),max(bar.x*.55,bar.y));
        #endif
        } else if (material < 9.5) {
            vec2 pane = abs(fract(uv)-.5);
            vec2 frame = clamp((vec2(.429,.414)-pane)/pixel+.5,0.,1.);
            vec2 pitch = vec2(4.,6.);
            vec2 bar = clamp((vec2(.029)-abs(fract(uv*pitch+.5)-.5))/(pixel*pitch)+.5,0.,1.);
            float grille = max(bar.x,bar.y) * (1.-smoothstep(.25,.68,max(pixel.x*pitch.x,pixel.y*pitch.y)));
            vec3 glass = mix(vec3(.48,.656,.719),vec3(.115,.19,.251),smoothstep(.04,.85,uv.y));
            if (night) glass = mix(vec3(.17,.28,.45),vec3(3.13,1.93,.89),smoothstep(.55,.78,uv.y));
            surface = mix(vec3(.862,.816,.733),mix(glass,vec3(.18,.22,.25),grille),frame.x*frame.y);
            surface = mix(surface,vec3(.23,.306,.35),clamp((.098-uv.y)/pixel.y+.5,0.,1.));
            surface += .35*clamp((.015-abs(uv.y-.098))/pixel.y+.5,0.,1.);
        } else if (material > 10.5 && material < 11.5) {
            vec2 seam = clamp((.04-abs(fract(uv*vec2(3.,.5))-.5))/(pixel*vec2(3.,.5))+.5,0.,1.);
            surface = vec3(.395,.441,.462)-.06*max(seam.x,seam.y);
        } else if (material < 12.5) {
            bool counter = material < 10.5;
            float slat = clamp((.056-abs(fract(uv.x*27.)-.5))/(pixel.x*27.)+.5,0.,1.);
            surface = vec3(.88,.588,.286)-slat*.11;
            if(counter){
                vec2 d = abs(uv-vec2(.5,.416));
                vec2 hatch = clamp((vec2(.369,.215)-d)/pixel+.5,0.,1.);
                float light = .81-.4*uv.y+.21*abs(fract(uv.x*4.)-.5);
                vec3 inside = night ? vec3(3.9,2.4,1.04) : vec3(.39,.31,.215);
                float grill = clamp((.023-abs(uv.y-.53))/pixel.y+.5,0.,1.);
                surface = mix(surface,inside*light*(1.-grill*.45),hatch.x*hatch.y);
                surface *= .83+.17*smoothstep(.19,.28,uv.y);
            } else {
                vec2 d = abs(uv-vec2(.5,.608));
                vec2 panel = clamp((vec2(.157,.364)-d)/pixel+.5,0.,1.);
                surface = mix(surface,uv.y<.46?vec3(.21,.287,.295):vec3(.657,.403,.19),panel.x*panel.y);
            }
            surface = mix(surface,vec3(.23,.25,.26),step(.954,uv.y)+step(uv.y,.061));
        #ifdef HAS_UNIFORM_u_height
        } else if (material < 14.5) {
            // Distances from the painted lines of a football pitch or tennis
            // court, in metres. Integrated coverage keeps fine lines quiet.
            bool soccer = material < 13.5;
            vec2 p = abs(uv);
            vec2 bound = soccer ? vec2(52.5,34.) : vec2(11.885,5.485);
            vec2 rim = abs(bound-p);
            float line = max(min(rim.x,rim.y),max(p.x-bound.x,p.y-bound.y));
            if(soccer) {
                float stripe = .5-abs(fract(uv.x/14.)-.5);
                surface = mix(vec3(.286,.534,.28),vec3(.397,.637,.334),smoothstep(.19,.31,stripe));
                line = min(line,abs(length(p)-9.15));
                if(p.y<34.) line = min(line,p.x);
                vec2 box = vec2(52.5-p.x,p.y);
                if (box.x>=0.) {
                    vec2 area = box-vec2(16.5,20.16);
                    vec2 small = box-vec2(5.5,9.16);
                    line = min(line,min(abs(max(area.x,area.y)),abs(max(small.x,small.y))));
                    float spot = length(box-vec2(11.,0.));
                    if(box.x>16.5)line=min(line,abs(spot-9.15));
                    line = min(line,min(length(p),spot)-.15);
                    if(p.y<34.)line=min(line,abs(length(rim)-1.));
                }
            } else {
                surface = v_color.b>.7?vec3(.737,.368,.22):v_color.b>.3?vec3(.176,.416,.6):vec3(.235,.526,.338);
                if(p.x<11.885) line=min(line,abs(p.y-4.115));
                if(p.y<=4.115) line=min(line,abs(p.x-6.4));
                if(p.x<6.4) line=min(line,p.y);
                surface *= 1.-.27*(1.-smoothstep(.02,.31,abs(uv.x-.43)));
            }
            float px = max(pixel.x,pixel.y);
            float paint = clamp(((soccer?.091:.051)-line)/px+.5,0.,1.)*min(1.,(soccer?.45:.24)/px);
            surface = mix(surface,vec3(.968,.979,.934),paint);
        } else if (material > 16.5 && material < 17.5) {
            float seam = clamp((.013-abs(fract(uv.y*4.)-.5)*.25)/pixel.y+.5,0.,1.);
            float strip = .5-abs(fract(uv.x*.5)-.5);
            surface = vec3(.671,.569,.444) - .16*seam + .093*strip;
        } else if (material < 18.5) {
            bool tennis = material > 15.5 && material < 16.5;
            bool goal = material < 15.5;
            vec2 cell = abs(fract(uv*(tennis?vec2(18.,18.):vec2(6.,12.)))-.5);
            bool bar = (goal && (edge>=3.51 || uv.y>.936)) || (tennis && uv.y>.93);
            bool fine = pixel.x < (tennis?.037:.085);
            if(!bar && (goal || (fine && min(cell.x,cell.y) > (tennis?.146:.083))))discard;
            surface = bar?vec3(.966,.963,.923):tennis?vec3(.211,.241,.205):vec3(.665,.754,.599);
        } else if (material < 21.5) {
            bool highway = material > 19.5 && material < 20.5;
            surface = material < 19.5 ? vec3(.402,.395,.362) : highway ? vec3(.51,.58,.64) : vec3(.69,.7,.7);
            if(highway){
                float dash = clamp((.235-abs(fract(uv.y*.2)-.5))/(pixel.y*.2)+.5,0.,1.);
                float line = max(clamp((.02-edge)/pixel.x+.5,0.,1.)*dash,clamp((.02-abs(edge-.84))/pixel.x+.5,0.,1.));
                surface = mix(surface,vec3(.958,.941,.881),line);
            }
            surface *= 1.-.26*smoothstep(.88,.96,edge);
        } else {
            // Side rails share two thin panels per bridge segment.
            if(edge>.17 && edge<.9 && abs(edge-.55)>.04 && abs(fract(uv.y*.4)-.5)>.033) discard;
            surface = vec3(.38,.458,.516);
        #endif
        }
        vec3 fog = night ? vec3(.16,.24,.38) : vec3(.81,.88,.94);
        surface *= v_facade.w;
        if(night) surface *= vec3(.26,.35,.47);
        fragColor = vec4(mix(surface,fog,v_color.r*.76),1.);
        return;
    }
`;
