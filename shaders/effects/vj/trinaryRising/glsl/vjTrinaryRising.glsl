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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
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

// Intersect all three pairs of slab faces in local coordinates.
vec4 plankHit(vec3 o, vec3 d, vec3 b) {
    vec3 inv = (2.0*step(vec3(0.0),d)-vec3(1.0))/max(vec3(0.00001),abs(d));
    vec3 nearPlane = -o*inv-b*abs(inv);
    vec3 farPlane = -o*inv+b*abs(inv);
    float nearT = max(max(nearPlane.x,nearPlane.y),nearPlane.z);
    float farT = min(min(farPlane.x,farPlane.y),farPlane.z);
    if (nearT<0.0 || nearT>farT) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    return vec4((o+d*nearT)/b,nearT);
}
vec3 bevelNormal(vec3 localPoint) {
    vec3 w = smoothstep(vec3(0.93),vec3(1.0),abs(localPoint));
    return sign(localPoint)*w/max(length(w),0.00001);
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 moon = p - vec2(0.19 * sin(t), 0.387 + 0.059 * cos(3.0 * t));
    float r = length(moon);
    float radius = 0.31 + 0.066 * 0.18;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 skyWindow = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 3.0, 52.0); }
    vec2 stars = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16));

    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(3.2 * windPos.x - 0.86 * windPos.y, 3.1 * windPos.y + 0.23 * sin(6.1 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.86 * sin(t + 0.36 * stratus.y), 0.23 * cos(2.0 * t - 0.27 * stratus.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.51);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.913), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.359), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The moons eclipse one another at conjunction. Smaller orbits pass behind.
    for (int k = 0; k < 3; k++) {
        float s = float(k);
        float turn = 2.0 * t + 0.61 + 3.14159 * s + 0.64 * sin(t);
        float mainBody = smoothstep(1.0, 2.0, s);
        float depth = 0.87 + 0.192 * cos(turn);
        vec2 orbit = vec2((1.096 + 0.244 * 0.24) * sin(turn), 0.241 * cos(turn) * cos(2.0 * t) + 0.124 * sin(turn) + 0.21 * sin(3.0 * t));
        vec2 q = moon - orbit * (1.0 - mainBody);
        float size = radius * mix(0.613 * depth, 1.118 + 0.11 * sin(3.0 * t), mainBody);
        float d = length(q) - size;
        float rim = angleOf(q) + 3.0 * t + s;
        float tint = 0.183 * s - 0.194;
        col *= smoothstep(-0.012, 0.003, d);
        // Pitted basalt catches a different crescent of light on each body.
        float limb = sqrt(max(0.0, 1.0 - dot(q, q) / (size * size)));
        vec2 basin = rot(q / size, t + s) * 3.16 + vec2(limb * 2.43, s * 7.13);
        float craters = relief(basin);
        float craterWall = bell(21.3 * (craters - 0.621));
        float impact = grit(basin * 5.21);
        float waxing = smoothstep(0.14, 1.0, cos(rim) * length(q) / size - 0.429 * limb);
        vec3 planet = pigment(tint + 0.121 * craters) * (craters + 0.39 * impact) * (0.088 + 1.1 * waxing);
        planet += sunlit * (0.076 + 0.58 * waxing) * craterWall;
        planet += coldSky * 0.27 * impact * bell(13.17 * d);
        col += planet * (1.0 - smoothstep(-0.014, 0.0, d));
        col += pigment(tint) * (0.53 + 0.98 * ridge(cos(rim))) * bell(33.0 * (d + 0.032));
        col += enamel(d, 0.014, tint, q.x * 7.0 + 4.0 * t);
        col += pigment(tint) * 0.52 * bell(11.0 * d);
        col += vec3(1.28 * ridge(cos(2.0 * rim)) * bell(76.0 * d));
    }
    float h = -p.y - 0.172 + 0.07 * 0.18;
    float z = 1.0 / (0.086 + max(0.0, h));
    float x = p.x * z + 0.66 * cos(1.32 * z + 4.0 * t);
    float grid = min(abs(cell(x * 0.88)), abs(cell(1.18 * z + 8.0 * t / TAU)));
    vec3 floorLight = neon(grid, 0.017 + 0.014 * 0.16, 0.12 + 0.02 * z);
    floorLight += neon(abs(x) - 1.64, 0.029, 0.25);
    floorLight += pigment(-0.164) * ridge(cos(2.44 * z + 7.0 * t)) * bell(2.71 * x);
    float distant = 1.0 - smoothstep(0.21, 0.64, fwidth(z));
    floorLight *= (0.13 + 0.87 * distant) * smoothstep(0.0, 0.127, h);
    vec2 floorPos = vec2(x * 3.41 + 0.38 * sin(2.0 * t - z), z * 8.17 + 1.36 * cos(t - x));
    float wet = relief(floorPos);
    float glassEdge = bell(17.81 * (grid - 0.076));
    vec3 mirrored = mix(coldSky, sunlit, (0.5 + 0.5 * cos(3.17 * x - 2.0 * t)));
    floorLight += mirrored * (0.131 + 0.61 * glassEdge) * (0.18 + 1.17 * wet) * distant;
    floorLight += (coldSky + 0.58 * sunlit) * bell(6.1 * h) * (0.22 + 0.39 * wisps);
    // The grid sits beneath broken obsidian sheets with bevelled seams.
    vec2 plates = vec2(1.77 * x + 0.71 * z, 2.31 * z + 12.0 * t / TAU);
    vec2 slate = fract(plates) - vec2(0.5);
    float stoneID = sin(11.2 * floor(plates.x) + TAU * 5.0 * floor(plates.y) / 12.0);
    float plane = abs(slate.x + stoneID * 0.71 * slate.y) - 0.124;
    float seam = max(abs(slate.x), abs(slate.y)) - 0.477;
    float shard = min(abs(plane), abs(seam));
    float surface = 0.19 + 0.34 * step(slate.x, stoneID * slate.y) + wet * 0.21;
    float border = smoothstep(0.49, 1.69, abs(x)) * distant;
    vec3 plateLight = mirrored * (surface * 0.47 + 0.51 * bell(33.7 * shard));
    plateLight += sunlit * 0.91 * ridge(cos(11.17 * z + 9.0 * t + stoneID)) * bell(12.1 * seam);
    floorLight = mix(floorLight, plateLight, border * smoothstep(-0.61, 0.41, stoneID) * 0.86);
    col = mix(col, floorLight, smoothstep(-0.003, 0.012, h));
    col += pigment(0.23) * 0.38 * bell(h * 14.0);

    vec3 sight = normalize(vec3(moon,3.0));
    vec3 skyEye = vec3(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3(sight.xy * rigFov(), sight.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float nearestStone = 90.0;
    for (int i = 0; i < 14; i++) {
        float j = float(i);
        float arc = j*TAU/14.0+0.52*sin(2.0*t-j*TAU/7.0);
        float wobble = sin(2.31*j+3.0*t);
        float spin = 3.14*j-3.0*t;
        vec3 axis = vec3(cos(spin),0.0,sin(spin));
        vec3 flank = vec3(-sin(spin)*sin(arc),cos(arc),cos(spin)*sin(arc));
        vec3 extent = vec3(0.046,0.096+0.031*wobble,0.053);
        vec3 place = vec3(1.163*cos(arc),0.39*sin(arc)+0.127*wobble,3.0+0.61*sin(arc));
        vec4 rock = ovalHit(sight,place - skyEye,axis,flank,extent);
        if (rock.w<nearestStone && (place.z<3.0 || r>radius*1.19)) {
            nearestStone = rock.w;
            vec3 sn = ovalNormal(rock.xyz,axis,flank,extent);
            vec3 material = mix(coldSky,sunlit,0.5+0.5*wobble);
            col = glazeSurface(material,sn,sight,normalize(vec3(-0.68,0.42,-0.56)),0.66);
        }
    }
    vec3 bankRay = normalize(vec3(abs(p.x),-h,1.41));
    vec3 bankOrigin = vec3(sign(p.x)*0.067*sin(3.0*t),0.06,0.41+0.1*cos(2.0*t));
    float bankSide = sign(p.x);
    if (rigChanged()) {
        bankSide = 2.0 * step(0.0, p.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
        bankOrigin = rigOrigin(bankOrigin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        bankRay = rigDirection(normalize(vec3(bankRay.xy * rigFov(), bankRay.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        bankSide = 2.0 * step(0.0, bankRay.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
    }
    float nearest = 90.0;
    vec3 localHit = vec3(0.0);
    vec3 normalHit = vec3(0.0);
    float tintHit = 0.0;
    for (int i = 0; i < 19; i++) {
        float j = float(i);
        float u = 0.5+0.5*sin(4.31*j+2.4*bankSide);
        float v = 0.5+0.5*cos(j*1.86+u*1.98);
        float az = j*0.71+0.21*cos(t);
        float lean = 0.15+0.13*cos(4.0*t+j+1.13*sin(t-0.78*j))+0.13*0.24;
        float sizeY = 0.521+0.847*v+0.25*0.24;
        vec3 halfSize = vec3(0.078+0.089*u,sizeY,0.171);
        vec3 anchor = vec3(2.18-0.47*u+0.033*j,-1.11+sizeY*0.84,1.32+0.316*j);
        vec3 base = bankOrigin-anchor;
        vec3 o = vec3(rot(base.xy,lean),base.z);
        vec3 d = vec3(rot(bankRay.xy,lean),bankRay.z);
        vec2 oa = rot(o.xz,az);
        vec2 da = rot(d.xz,az);
        vec4 hit = plankHit(vec3(oa.x,o.y,oa.y),vec3(da.x,d.y,da.y),halfSize);
        if (hit.w<nearest) {
            nearest = hit.w;
            localHit = hit.xyz;
            tintHit = u;
            vec3 face = bevelNormal(hit.xyz);
            vec2 flatN = rot(face.xz,-az);
            normalHit = vec3(rot(vec2(flatN.x,face.y),-lean),flatN.y);
        }
    }
    if (nearest<89.0) {
        vec3 world = bankRay*nearest+bankOrigin;
        vec2 uv = vec2(world.x+0.61*world.z,world.y);
        float rock = relief(uv*vec2(7.3,17.0));
        float nDotL = max(0.0,dot(normalHit,normalize(vec3(-0.73,0.68,0.47))));
        float shade = 0.19+0.81*smoothstep(-0.99,0.71,world.y);
        vec3 view = reflect(bankRay,normalHit);
        float rimGlow = bell(13.0*(view.y+0.32*view.x-0.26));
        float chip = bell(27.0*(rock-0.57));
        float laser = bell(7.0*sin(6.31*world.y+2.37*world.z-6.0*t));
        vec3 block = pigment(0.29*tintHit)*(0.17+0.54*nDotL+0.32*rock);
        block += sunlit*(0.36*nDotL+1.83*laser+0.71*chip)+coldSky*(1.92*rimGlow+0.31);
        block += vec3(0.47+0.16)*bell(19.0*(localHit.y-0.941));
        col = mix(block*shade,0.56*sunlit+0.32*coldSky,0.67*smoothstep(2.1,7.41,nearest));
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
