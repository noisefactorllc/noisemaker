#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 right = vec3(1.0, 0.0, 0.0);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 ahead = vec3(0.0, 0.0, -1.0);
    vec3 eye = rigOrigin(vec3(0.0), right, up, ahead, 5.0);
    vec3 ray = rigDirection(vec3(film * rigFov(), -lens), right, up, ahead);
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const float TAU = 6.28318530718;

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Smooth lattice field. Integer corner products stay inside exact float range.
float grit(vec2 p) {
    vec2 base = floor(p);
    vec2 f = fract(p);
    f = f * f * (vec2(3.0) - 2.0 * f);
    vec4 u = vec4(base.x) + vec4(0.0, 1.0, 0.0, 1.0);
    vec4 v = vec4(base.y) + vec4(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    vec4 z = (u + vec4(57.0)) * (v + vec4(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

float relief(vec2 p) {
    vec2 q = vec2(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
vec4 ovalHit(vec3 rayDir, vec3 center, vec3 axis, vec3 flank, vec3 radii) {
    vec3 up = cross(axis,flank);
    vec3 o = -vec3(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    vec3 d = vec3(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    float inv = 1.0/dot(d,d);
    float closeT = -dot(o,d)*inv;
    vec3 foot = o+closeT*d;
    float delta = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    float nearT = closeT-sqrt(delta*inv);
    return vec4(o+d*nearT,nearT);
}

vec3 ovalNormal(vec3 localPos, vec3 axis, vec3 flank, vec3 radii) {
    vec3 v = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

vec3 glazeSurface(vec3 tint, vec3 n, vec3 rayDir, vec3 key, float grain) {
    vec3 view = reflect(rayDir,n);
    float rim = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    float lamp = ridge(max(dot(view,key),0.0));
    float panel = bell(21.0*(view.y+0.29*view.x-0.43));
    vec3 enamelLight = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3(1.4*lamp*lamp*lamp+0.181*panel);
}

// Clip the ray to the finite cylinder, then resolve its rounded caps.
vec4 spineHit(vec3 rayDir, vec3 a, vec3 b, float radius) {
    vec3 path = b - a;
    float axial = dot(rayDir, path);
    vec3 screen = path - rayDir * axial;
    float screen2 = dot(screen, screen);
    float u = -dot(screen, a) / max(0.0000001, screen2);
    vec3 centre = a + path * clamp(u, 0.0, 1.0);
    vec3 miss = cross(centre, rayDir);
    vec4 emptyHit = vec4(0.0, 0.0, 0.0, 99.0);
    if (dot(miss, miss) >= radius * radius) { return emptyHit; }

    float end = 0.0;
    if (screen2 > 0.0000001) {
        float path2 = dot(path, path);
        vec3 foot = a + path * u;
        vec3 offset = rayDir * dot(rayDir, foot) - foot;
        float halfChord = sqrt(max(0.0, radius * radius - dot(offset, offset)) * path2 / screen2);
        float joint = u - halfChord * axial / path2;
        if (joint >= 0.0 && joint <= 1.0) {
            float z = dot(rayDir, foot) - halfChord;
            return vec4((z * rayDir - a - joint * path) / radius, z);
        }
        end = step(1.0, joint);
    } else if (axial < 0.0) {
        end = 1.0;
    }
    centre = a + end * path;
    float depth = dot(centre, rayDir);
    vec3 offset = depth * rayDir - centre;
    float h = radius * radius - dot(offset, offset);
    if (h <= 0.0) { return emptyHit; }
    float z = sqrt(h);
    return vec4((offset - rayDir * z) / radius, depth - z);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Refracted light and suspended motes pass behind the silhouette.
    vec2 waterUV = p;
    if (rigChanged()) { waterUV = rigLayerUV(p, 2.83, 13.0); }
    vec2 siltUV = p;
    if (rigChanged()) { siltUV = rigLayerUV(p, 2.83, 6.7); }
    float veil = waterUV.x - 0.26 * waterUV.y + 0.21 * sin(3.7 * waterUV.y + 2.0 * t);
    float ray = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    float shaft = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    vec2 dust = siltUV * 5.0 + vec2(0.34 * sin(2.0 * t + siltUV.y), 8.0 * t / TAU);
    vec2 tile = floor(dust);
    vec2 grain = fract(vec2(tile.x, fract(tile.y * 0.125) * 8.0) * vec2(0.1977, 0.1643));
    grain += vec2(dot(grain, grain.yx + vec2(15.19)));
    float scatter = 18.0 * fract((grain.x + grain.y) * grain.y);
    vec2 mote = fract(dust) - vec2(0.5) - 0.26 * sin(vec2(scatter, 2.3 * scatter));
    float sparks = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.935) * (0.14 + 0.14 * shaft) * bell(1.6 * (waterUV.y - 0.76));
    col += pigment(0.138) * (0.16 * bell(1.57 * length(waterUV)) + (0.34 + 0.37 * 0.16) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    vec2 driftUV = waterUV + vec2(0.21 * sin(t), -0.073 * cos(2.0 * t));
    float depthUV = max(0.15, 1.47 - waterUV.y);
    float beamUV = (waterUV.x + 1.13 + 0.28 * cos(t)) / depthUV;
    float mist = relief(3.7 * driftUV + 0.47 * vec2(cos(t - 2.03 * driftUV.y), sin(2.0 * t + 1.51 * driftUV.x)));
    float shaftField = relief(vec2(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    float lensLight = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    vec2 surface = vec2(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    float caustics = relief(surface + vec2(mist, shaftField));
    float laceLight = bell(16.4 * (caustics - 0.528));
    vec3 sunlight = mix(pigment(0.867), vec3(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, waterUV.y);
    col += pigment(0.935) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * waterUV.y);

    // Build a reef of standing corals with a staggered shoal moving between them.
    vec3 rd = normalize(vec3(p,2.83));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.83);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.48+0.31*sin(t),0.89,-0.38));
    float nearest = 90.0;
    for (int j = 0; j < 3; j++) {
        float layer = float(j);
        float z = 2.18+layer*1.35;
        float offset = 0.19*sin(t)+0.16*layer;
        // Leaning tips can cross a cell edge. Compare depths even where
        // adjacent stems overlap, including the oblique rays near the edges.
        if (rigChanged() && (abs(rd.z) < 0.08 || (z - rayEye.z) * rd.z <= 0.0)) { continue; }
        float nearestId = floor((p.x*z/2.83-offset)*5.13+0.5);
        if (rigChanged()) { nearestId = floor((rayEye.x + rd.x * (z - rayEye.z) / rd.z - offset) * 5.13 + 0.5); }
        float reach = 0.247 + 0.145 * abs(rd.x / rd.z);
        int count = int(floor(reach * 5.13 + 0.5));
        for (int k = -count; k <= count; k++) {
            float id = nearestId + float(k);
            float seed = grit(vec2(id,7.3*layer));
            vec3 axis = normalize(vec3(0.09*sin(t*2.0+id),1.0,0.038));
            vec3 foot = vec3(id/5.13+offset+0.072*(seed-0.5),-1.11*z/2.83,z);
            if (rigChanged()) { foot -= rayEye; }
            vec3 tip = foot+axis*(0.085+0.51*seed*seed+0.28*layer);
            vec4 coral = spineHit(rd,foot,tip,0.058+seed*0.033);
            if (coral.w<nearest) {
                nearest = coral.w;
                float ridgeLine = cos(61.0*dot(rd*nearest-foot,axis)+0.83*coral.x);
                float openTop = max(0.0,dot(axis,coral.xyz));
                vec3 skin = pigment(0.852+0.04*seed)*(0.275+0.171*ridgeLine);
                col = glazeSurface(skin,coral.xyz,rd,key,seed)*(1.0-0.83*openTop);
                col += sunlight*bell(17.0*(openTop-0.56))*(0.62+0.16);
                col *= 0.29+0.33*seed;
            }
        }
    }
    for (int j = 0; j < 2; j++) {
        float layer = float(j);
        float z = 2.56+1.66*layer;
        float drift = 0.19*sin(t+1.41*layer);
        float stepX = 1.06-0.27*layer;
        float across = p.x * z / 2.83 - drift;
        if (rigChanged()) {
            if (abs(rd.z) < 0.08 || (z - rayEye.z) * rd.z <= 0.0) { continue; }
            across = rayEye.x + rd.x * (z - rayEye.z) / rd.z - drift;
        }
        float nearestId = floor(across / stepX + 0.5);
        float span = 0.65 + 0.81 * abs(rd.x / rd.z);
        int neighbours = int(floor(span / stepX + 0.5));
        for (int neighbour = -neighbours; neighbour <= neighbours; neighbour++) {
            float id = nearestId + float(neighbour);
            if (abs(across - id * stepX) > span) { continue; }
            float beat = 4.0*t+id*2.14+1.6*layer+1.11*sin(t-1.57*id);
            float kick = pulse(beat);
            float spin = 0.65*id+0.58*sin(t+layer-1.27*id)+0.31*sin(beat);
            vec3 pos = vec3(id*stepX+drift,0.16+0.39*sin(2.0*t+id-0.91*layer+0.41*sin(t-id))+0.118*kick,z+0.137*cos(spin));
            if (rigChanged()) { pos -= rayEye; }
            vec3 rayGap = cross(pos, rd);
            if (dot(rayGap, rayGap) > 0.95) { continue; }
            vec3 axis = normalize(vec3(0.29*cos(spin),1.0,0.423*sin(spin*2.0)));
            vec3 finAxis = normalize(cross(axis,vec3(sin(spin)*0.67,0.0,1.0)));
            vec3 muzzle = cross(axis,finAxis);
            float tint = 0.094+0.092*cos(id);
            vec3 radii = vec3(0.303+0.062*kick,0.177-0.039*kick+0.036*0.18,0.161);
            vec4 mantle = ovalHit(rd,pos,axis,finAxis,radii);
            float fog = 1.0-0.63*layer;
            if (mantle.w<nearest) {
                nearest = mantle.w;
                vec3 n = ovalNormal(mantle.xyz,axis,finAxis,radii);
                float meridian = atan(mantle.y,mantle.z+0.00001);
                float patches = relief(mantle.xy*7.8+vec2(1.71*mantle.z));
                float fleck = smoothstep(0.63,0.81,patches);
                float line = ridge(cos(11.0*meridian+1.63*sin(mantle.x*4.0-beat)));
                vec3 skin = pigment(tint)*(0.23+0.63*line+0.33*patches);
                skin += pigment(-0.071)*(0.36+0.79*fleck)*pulse(19.0*mantle.x-beat);
                // A chevron of photophores sits under the translucent mantle.
                float lateral = abs(mantle.y)-0.43;
                float fold = mantle.x+0.51-0.28*lateral-0.28*lateral*lateral;
                float socket = abs(fold)+0.31*abs(lateral);
                float inset = (1.0-smoothstep(0.053,0.139,socket))*smoothstep(0.18,0.41,mantle.z);
                vec3 slope = axis-finAxis*sign(mantle.y)*(0.28+0.56*lateral);
                vec3 facet = normalize(n-0.56*slope*inset*clamp(fold*22.0,-1.0,1.0));
                float strand = bell(48.0*(fold-0.013))*bell(5.1*lateral);
                float twinkle = pulse(9.0*meridian-beat);
                float pearls = bell(4.8*sin(28.0*lateral))*bell(33.0*(fold+0.053));
                vec3 gleam = (sunlight+vec3(0.21))*(strand+0.49*pearls)*(0.56+0.71*twinkle+0.27*0.16);
                vec3 coat = glazeSurface(skin,facet,rd,key,patches)+sunlight*fleck*(0.73+0.16);
                col = fog*(coat*(1.0-0.83*inset)+gleam*inset);
            }
            for (int k = 0; k < 2; k++) {
                float side = float(k)*2.0-1.0;
                vec3 sail = normalize(axis+side*(0.34+0.34*kick)*finAxis);
                vec3 edge = cross(muzzle,sail);
                vec3 gill = pos+side*0.162*finAxis+0.124*axis;
                vec3 size = vec3(0.183,0.054+0.036*0.18,0.044);
                vec4 wing = ovalHit(rd,gill,sail,edge,size);
                if (wing.w<nearest) {
                    nearest = wing.w;
                    vec3 n = ovalNormal(wing.xyz,sail,edge,size);
                    float ribs = ridge(cos(23.0*wing.x-beat));
                    col = glazeSurface(pigment(0.216)*(0.21+ribs),n,rd,key,ribs)*fog;
                }
            }
            // Only rays near the trailing cone need the articulated arms.
            vec3 hub = pos - axis * 0.48;
            vec3 delta = cross(hub, rd);
            if (dot(delta, delta) < 0.48) {
                for (int k = 0; k < 6; k++) {
                    float strand = TAU*float(k)/6.0+spin;
                    vec3 radial = finAxis*cos(strand)+muzzle*sin(strand);
                    vec3 end = pos-0.186*axis+0.084*radial;
                    // Bound the swept strand around the projected axis.
                    vec3 perpendicular = cross(rd, axis);
                    float gap = dot(perpendicular, end);
                    if (gap * gap > 0.069 * dot(perpendicular, perpendicular)) { continue; }
                    for (int m = 0; m < 5; m++) {
                        float f = float(m+1)*0.2;
                        vec3 start = end;
                        end = pos-axis*(0.18+0.615*f)+radial*(0.092+0.079*f*sin(4.1*f-beat+strand));
                        end += finAxis*(0.097+0.055*0.24)*f*sin(4.93*f-beat+0.81*sin(strand)+1.31*layer);
                        vec4 arm = spineHit(rd,start,end,0.021-0.012*f);
                        if (arm.w<nearest) {
                            nearest = arm.w;
                            float distanceAlong = dot(rd * arm.w - start, end - start) / dot(end - start, end - start);
                            float lengthwise = f - 0.2 * (1.0 - clamp(distanceAlong, 0.0, 1.0));
                            float glint = ridge(cos(lengthwise * 5.3 - beat + strand));
                            vec3 armSkin = pigment(tint + 0.036 * float(k)) * (0.33 + 0.33 * glint);
                            col = fog * (glazeSurface(armSkin, arm.xyz, rd, key, glint) + sunlight * glint * (0.38 + 0.16));
                            col *= smoothstep(-0.037, 0.31, lengthwise);
                        }
                    }
                }
            }
        }
    }
    // Carry linear light and coverage separately until the final resolve.
    col *= 0.86 + 0.26 * glow;
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
