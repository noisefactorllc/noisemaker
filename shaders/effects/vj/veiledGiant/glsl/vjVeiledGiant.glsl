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
    vec2 moon = p - vec2(-0.228 + 0.106 * sin(t), 0.17 + 0.119 * cos(2.0 * t));
    float r = length(moon);
    float radius = 0.613 + 0.066 * 0.18;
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
    vec2 stratus = vec2(1.43 * windPos.x + 0.32 * windPos.y, 9.2 * windPos.y + 0.52 * sin(2.5 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.32 * sin(t + 0.36 * stratus.y), 0.52 * cos(2.0 * t - 0.27 * stratus.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.539), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.026), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    vec2 q = rot(moon, 0.219 + 0.19 * 0.24 + 0.115 * sin(2.0 * t));
    float disc = 1.0 - smoothstep(-0.005, 0.0, r - radius);
    col *= 1.0 - disc;
    float limb = sqrt(max(0.0, 1.0 - r * r / (radius * radius)));
    float longitude = angleOf(vec2(limb + 0.003, q.x / radius));
    float cloud = 3.0 * longitude + 5.0 * t + 6.9 * q.y;
    float latitude = q.y + 0.031 * sin(cloud) + 0.058 * limb + 0.009 * sin(4.0 * cloud + 31.0 * q.y);
    float band = 17.0 * latitude + 1.21 * sin(7.4 * latitude + 0.38 * sin(cloud));
    float lit = smoothstep(-0.06, 0.631, q.x + 0.346 * limb);
    // Curl the cloud belts into the eye of a long-lived anticyclone.
    vec2 vortex = vec2(sin(longitude + t + 0.87 * sin(2.0 * t - latitude * 4.77)) * 0.72, 2.11 * (latitude - 0.148));
    float vortexR = length(vortex);
    vec2 cloudUV = rot(vortex, 3.27 * bell(4.13 * vortexR));
    float stormField = relief(cloudUV * vec2(6.2, 17.1));
    float vortices = relief(vec2(14.71 * cloudUV.x + stormField, 42.13 * cloudUV.y + 1.74 * stormField));
    band += 0.74 * stormField + 0.58 * vortices;
    col += pigment(0.024 + 0.088 * cos(band)) * disc * (0.136 + 0.87 * lit) * (0.28 + 0.89 * pulse(band) + 0.19 * pulse(6.0 * band));
    col += pigment(0.471) * (0.091 + 0.67 * bell(16.2 * (r - radius))) * (1.0 - disc);
    col += neon(r - radius, 0.0062, 0.132) * (0.39 + lit);
    col += sunlit * disc * lit * ((0.26 + stormField) * vortices + 0.82 * bell((vortexR - 0.171) * 24.0));
    col += coldSky * disc * (0.18 + 0.41 * lit) * bell(15.47 * (vortices - 0.694));
    vec2 ellipse = q * vec2(1.0, 4.1 - 0.24 + 0.91 * sin(2.0 * t));
    float orbit = length(ellipse) - 1.228;
    float path = angleOf(ellipse);
    float debris = 0.14 + 0.67 * pulse(71.0 * path - 19.0 * t + 4.0 * 0.24) + 0.42 * pulse(37.0 * path - 11.0 * t);
    float cover = 1.0 - disc * smoothstep(-0.04, 0.04, q.y);
    float umbra = bell(21.0 * (q.y + 0.116 + 0.18 * limb));
    col *= 1.0 - 0.71 * disc * umbra;
    float glacier = grit(rot(ellipse, 0.12 * sin(t + 2.83 * length(ellipse))) * 26.9);
    float ice = bell(7.81 * orbit) * (0.35 + 0.58 * cos(70.0 * orbit)) * (0.42 + glacier);
    col += sunlit * cover * max(0.0, ice) * (0.57 + 0.67 * debris);
    col += debris * cover * enamel(orbit, 0.137, 0.114, 3.0 * path - 5.0 * t);
    col += cover * neon(orbit - 0.21, 0.007, 0.436) * (0.23 + 0.77 * pulse(6.0 * path + 5.0 * t));
    vec3 sight = normalize(vec3(q,3.0));
    vec3 skyEye = vec3(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3(sight.xy * rigFov(), sight.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float nearestStone = 90.0;
    for (int i = 0; i < 14; i++) {
        float j = float(i);
        float arc = j*TAU/14.0+0.63*sin(t-j*TAU/14.0)+0.18*sin(3.0*t+j*TAU/7.0);
        float wobble = sin(2.31*j+3.0*t);
        float spin = 3.14*j-3.0*t;
        vec3 axis = vec3(cos(spin),0.0,sin(spin));
        vec3 flank = vec3(-sin(spin)*sin(arc),cos(arc),cos(spin)*sin(arc));
        vec3 extent = mix(vec3(0.122),vec3(0.033,0.042+0.011*wobble,0.043),step(0.51,j));
        vec3 place = vec3(1.471*cos(arc),1.471*sin(arc)/(4.1-0.24+0.91*sin(2.0*t))+0.042*wobble,3.0+0.54*sin(arc));
        vec4 rock = ovalHit(sight,place - skyEye,axis,flank,extent);
        if (rock.w<nearestStone && (place.z<3.0 || r>radius)) {
            nearestStone = rock.w;
            vec3 sn = ovalNormal(rock.xyz,axis,flank,extent);
            vec3 material = mix(coldSky,sunlit,0.5+0.5*wobble);
            col = glazeSurface(material,sn,sight,normalize(vec3(-0.68,0.42,-0.56)),0.66);
        }
    }
    // Sulphur pools separate the terraces. Reflections break against the cooling crust.
    float coast = p.y + 0.651 - 0.033 * sin(3.17 * p.x + t) - 0.073 * wisps;
    float poolDepth = 1.0 / (0.29 + max(-coast, 0.0));
    vec2 sulphur = vec2(3.57 * p.x * poolDepth + 0.81 * cos(t - 1.39 * poolDepth), 5.73 * poolDepth + 0.49 * sin(2.0 * t + 1.97 * p.x));
    float lava = relief(sulphur);
    float cooling = relief(sulphur * vec2(2.71, 1.73) + vec2(lava * 2.7));
    float split = bell(21.11 * (0.71 * lava + 0.29 * cooling - 0.51));
    float reflected = bell(3.06 * (moon.x + 0.41 * lava - 0.19));
    vec3 mirage = coldSky * (0.063 + 0.26 * cooling) + sunlit * (0.047 + 1.16 * reflected) * (0.24 + 0.78 * lava);
    mirage += pigment(0.961) * split * (0.41 + 1.07 * reflected);
    float slag = smoothstep(0.19, 0.43, -coast) * smoothstep(0.36, 0.58, lava);
    mirage = mix(mirage, coldSky * (0.021 + 0.074 * cooling) + sunlit * split, slag);
    col = mix(col, mirage, 1.0 - smoothstep(-0.021, 0.01, coast));
    col += sunlit * bell(39.1 * coast) * (0.156 + 0.56 * lava);

    vec3 bankRay = normalize(vec3(abs(p.x),p.y+0.376,1.41));
    vec3 bankOrigin = vec3(sign(p.x)*0.11*sin(2.0*t),0.06,0.33+0.18*cos(t));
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
        float lean = 0.071*cos(5.11*j);
        float sizeY = 0.48+0.437*v;
        vec3 halfSize = vec3(0.286+0.27*u,sizeY,0.36);
        vec3 anchor = vec3(1.46+0.62*u-0.036*j,-1.37+sizeY*0.88,1.12+0.218*j);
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
        float fissure = bell(9.0*sin(21.0*world.y+4.21*rock-2.0*t));
        vec3 block = coldSky*(0.19+0.28*rock)+sunlit*(0.14+0.51*rock+0.86*rimGlow)*nDotL;
        block += pigment(0.951)*(chip+fissure)*(0.21+1.78*bell(2.46*(world.y+0.37)));
        col = mix(block*shade,0.56*sunlit+0.32*coldSky,0.67*smoothstep(2.1,7.41,nearest));
    }
    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
