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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 moon = p - vec2(0.124 * sin(t), 0.054 + 0.071 * cos(3.0 * t));
    float r = length(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 skyWindow = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.0, 52.0); }
    vec2 stars = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16));

    float h = -p.y - 0.15 + 0.057 * 0.18;
    float z = 1.0 / (0.224 + max(0.0, h));
    float x = moon.x - 0.183 * sin(5.7 * p.y - 3.0 * t) - 0.042 * sin(p.y * 11.0 - 5.0 * t);
    float width = 0.077 + 0.087 * 0.24 + 0.46 * p.y * p.y;
    float passage = 8.0 * p.y - 5.0 * t;
    col += pigment(0.117 * p.y) * bell(x / width) * (0.71 + 0.92 * 0.18);
    col += vec3(1.92 * bell(4.8 * x / width) * (0.57 + 0.78 * pulse(passage)));
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float ribbon = x + width * (1.0 + 0.36 * k) * sin(4.0 * p.y - 2.0 * t + 1.57 * k);
        col += neon(ribbon, 0.003 + 0.004 * 0.16, 0.108 * k) * (0.19 + 0.51 * pulse(passage + k));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(3.16 * windPos.x - 0.56 * windPos.y, 8.2 * windPos.y + 0.49 * sin(3.3 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.56 * sin(t + 2.81 * p.y), 0.49 * cos(2.0 * t - 2.03 * p.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.33);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.384), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.97), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    if (h < 0.01 && h > -0.88) {
        // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
        float best = 1.0;
        float travel = 4.0;
        float prev = 0.24;
        float lastZ = 0.29;
        vec2 offset = vec2(0.69 * sin(t), 0.17 * sin(t));
        float terrainHeight = 0.0;
        vec3 slopeRay = vec3(p.x, (-h) + 0.24, 1.0);
        if (rigChanged()) {
            vec3 groundEye = rigOrigin(vec3(offset.x, 0.0, offset.y), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
            slopeRay = rigDirection(vec3(slopeRay.xy * rigFov(), slopeRay.z), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
            offset = groundEye.xz;
            terrainHeight = groundEye.y;
        }
        for (int k = 0; k < 14; k++) {
            float depth = 0.41 + 0.083 * float(k) + 0.0151 * float(k * k);
            vec2 footprint = vec2(p.x * depth, depth) + offset;
            if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
            float baseRock = grit(footprint * vec2(2.21, 1.44));
            float rough = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
            float reliefY = (0.69 + smoothstep(0.17,1.42,abs(footprint.x)) * 0.36) * baseRock + 0.129 * rough - 0.531;
            float gap = ((-h) + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
            if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
            if (gap < best) {
                best = gap;
                travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
            }
            if (gap < -0.005) { break; }
            lastZ = depth;
            prev = gap;
        }
        if (best < 0.03) {
            vec2 hit = vec2(p.x * travel,travel) + offset;
            if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
            vec2 mapUV = hit * vec2(2.21, 1.44);
            float base = grit(mapUV);
            float slopeX = grit(mapUV + vec2(0.047,0.0)) - base;
            float slopeZ = grit(mapUV + vec2(0.0,0.054)) - base;
            vec3 normal = normalize(vec3(-slopeX,0.02,-0.69 * slopeZ));
            float lit = max(0.0,dot(normal,vec3(0.75,0.33,0.57)));
            float strata = grit(hit * 11.2 + vec2(travel * 6.0,(-h) * travel * 39.0));
            float fade = smoothstep(0.47,4.9,travel);
            vec3 rock = coldSky * (0.059 + 0.14 * strata + 0.26 * fade);
            rock += sunlit * (0.13 + 0.93 * bell(1.7 * r)) * lit * (strata * 0.65 + 0.19);
            rock += sunlit * 0.35 * bell(91.0 * best) * strata;
            col = mix(col,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
        }
    }
    float wave = (0.012 + 0.023 * 0.16) * sin(17.0 * p.x * z + 7.0 * z + 3.0 * t) + 0.043 * sin(5.1 * p.x * z + 10.0 * z + 7.0 * t);
    float ripple = cell((z + wave) * 3.1 + 6.0 * t / TAU);
    float mask = bell((x + wave) * (2.1 + 0.66 * z));
    vec3 sea = (0.096 + mask * 0.637) * neon(ripple, 0.029 + 0.059 * 0.16, 0.16 + 0.052 * z);
    sea += pigment(0.043) * mask * 0.63 * bell(h * 2.0);
    float split = h + 0.118 + 0.174 * 0.24 + 0.061 * sin(4.0 * t + p.x * 2.1);
    col += pigment(-0.07) * 0.97 * bell(split * 28.0) * bell(1.61 * p.x);
    col += vec3(0.86 * bell(19.0 * h) * bell(x * 2.8));
    sea += pigment(0.035) * 0.91 * bell((x + 1.4 * wave) * 14.0) * bell(h * 1.8);
    vec2 rippled = vec2(p.x * z, z * 2.51) + vec2(0.24 * cos(2.0 * t - z), 0.72 * sin(t + 1.53 * p.x));
    float surface = relief(rippled * vec2(5.8, 9.1) + vec2(wave * 4.93));
    float foam = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.003, 0.1) * 0.48;

    // Curved wave fronts gather into foam toward the viewer.
    float nearWater = smoothstep(0.03, 0.53, h);
    vec2 wake = vec2(p.x * z, z + 0.21 * wave);
    float spray = relief(wake * vec2(5.7, 17.1) + vec2(0.38 * sin(t - 2.43 * wake.y), 0.32 * cos(2.0 * t + 4.23 * wake.x)));
    float ring = length(wake - vec2(0.19 * sin(t), 2.37));
    float swell = cos(31.3 * ring + 3.73 * surface + spray * 3.41 - 6.0 * t + 1.53 * sin(2.0 * t - 11.32 * ring));
    float breaking = bell(9.17 * (spray + 0.19 * swell - 0.641));
    vec3 foamLight = mix(coldSky, sunlit, mask);
    col += nearWater * foamLight * (0.059 + 0.67 * mask + 0.23 * 0.16) * breaking * (0.36 + 0.61 * surface);
    col += nearWater * sunlit * ridge(swell) * (0.03 + 0.61 * mask) * bell(1.58 * (ring - 0.76));

    vec2 fireflies = p * 4.7 + vec2(0.41 * sin(2.0 * t + p.y), 0.33 * cos(t + p.x));
    float flash = grit(floor(fireflies));
    vec2 gnat = fract(fireflies) - vec2(0.5) + 0.21 * vec2(cos(11.4 * flash + t), sin(23.14 * flash + 2.0 * t));
    float radial = length(gnat);
    float firelight = bell(radial * 21.2) * (1.0 - smoothstep(0.17, 0.29, radial));
    col += sunlit * (1.17 + 0.81 * 0.16) * ridge(cos(4.0 * t + 19.4 * flash)) * firelight;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
