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

float bedAt(vec2 q) {
    float river = q.x - 0.89 * sin(1.32 * q.y);
    float crest = 0.5 + 0.5 * cos(1.79 * q.x + 0.94 * q.y + 1.6 * sin(1.31 * q.y));
    float rocks = 0.65 * grit(q * 1.26) + 0.35 * grit(q * 3.78);
    return (0.172 + 0.47 * crest + 0.61 * rocks) * smoothstep(0.16 + 0.52 * 0.18, 1.51 + 0.61 * 0.18, abs(river));
}

vec3 terrain(vec3 sky, vec2 p, float t, vec3 lamp, float flash) {
    vec3 ro = vec3(0.14 * sin(2.0 * t), 1.276 + 0.13 * cos(2.0 * t) + 0.19 * 0.18, 0.92 + 0.47 * cos(t));
    vec3 ray = normalize(vec3(p.x, p.y - 0.138, 1.38));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.3);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    if (ray.y > 0.154) { return sky; }
    float d = 0.16;
    float prev = 0.0;
    float gap = 1.0;
    for (int i = 0; i < 46; i++) {
        vec3 samplePos = ro + d * ray;
        gap = samplePos.y - bedAt(samplePos.xz);
        if (gap <= 0.0 || d > 17.0) { break; }
        prev = d;
        d += clamp(0.41 * gap, 0.043 + 0.009 * d, 0.29 + 0.049 * d);
    }
    if (gap > 0.0 || d > 17.0) { return sky; }
    for (int i = 0; i < 5; i++) {
        float midD = 0.5 * (d + prev);
        vec3 q = ro + midD * ray;
        if (q.y > bedAt(q.xz)) { prev = midD; } else { d = midD; }
    }
    vec3 hit = ro + d * ray;
    float stepN = 0.009 + d * 0.0013;
    vec2 e = vec2(stepN, 0.0);
    float dx = bedAt(hit.xz + e) - bedAt(hit.xz - e);
    float dz = bedAt(hit.xz + e.yx) - bedAt(hit.xz - e.yx);
    vec3 n = normalize(vec3(-dx, 2.0 * stepN, -dz));
    vec3 sun = normalize(lamp);
    float shade = smoothstep(-0.17, 0.18, hit.y + 0.71 * sun.y - bedAt(hit.xz + 0.71 * sun.xz));
    float key = max(dot(sun, n), 0.0) * shade;
    float hot = ridge(dot(reflect(ray,n), sun));
    float rim = 1.0 - clamp(dot(n,-ray), 0.0, 1.0);
    float grain = grit(hit.xz * 19.7 + hit.yy * 3.9);
    float fissure = bell(17.0 * cell(8.1 * hit.y + 0.18 * grain + 0.31 * sin(3.1 * hit.x)));
    float river = hit.x - 0.89 * sin(1.32 * hit.z);
    float width = 0.119 + 0.51 * 0.18;
    float run = bell(0.762 * river / width) + (0.286 + 0.61 * 0.18) * bell(94.0 * (abs(river) - width));
    float current = ridge(cos(13.0 * river + 5.97 * hit.z - 7.0 * t + 1.86 * sin(t - 3.91 * river + 2.1 * hit.z)));
    vec3 rock = pigment(0.073) * (0.032 + key * (0.118 + grain * 0.367));
    rock += pigment(0.361) * (0.12 + 0.51 * rim) * (fissure + hot * shade);
    rock += (vec3(0.63, 0.29, 0.14) + pigment(0.561)) * run * (0.61 + 0.948 * 0.18 + 1.92 * current + 0.16);
    float fog = 1.0 - exp(-0.093 * d);
    vec3 mist = 0.31 * sky + pigment(0.12) * (0.147 + 0.193 * flash);
    return mix(mix(rock, mist, fog), sky, smoothstep(8.1, 16.5, d));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 moon = p - vec2(0.109 * sin(2.0 * t), 0.056 + 0.147 * cos(3.0 * t) + 0.257 * 0.18);
    float r = length(moon);
    float radius = 0.36 + 0.317 * 0.18;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 skyWindow = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 1.38, 52.0); }
    vec2 stars = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16));

    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(1.26 * windPos.x + 0.23 * windPos.y, 11.3 * windPos.y + 0.16 * sin(6.3 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.23 * sin(t + 0.36 * stratus.y), 0.16 * cos(2.0 * t - 0.27 * stratus.x)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.121), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.417 + 0.127 * 0.18), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    float spoke = cell(a * 21.0 / TAU + 0.42 * 0.24 + 4.0 * t / TAU + 0.075 * sin(3.0 * t + 3.0 * a));
    float edge = abs(spoke) - 0.154 * 0.16;
    float fan = bell(edge * 11.0) * (0.27 + 0.96 * pulse(5.0 * a - 4.0 * t + 1.13 * sin(3.0 * a + t))) * (0.39 + 1.54 * pulse(2.0 * a + t));
    float haze = 0.149 * cos(5.3 * p.x - 11.0 * p.y + 2.0 * t) + 0.091 * sin(7.5 * p.x + 19.0 * p.y + 5.0 * t);
    col += pigment(0.248 - 0.168 * r + 0.061 * sin(4.0 * a)) * (fan * (0.61 + wisps) + 0.314 + haze) * bell(r * 1.21);
    col += vec3(2.71 * bell(6.9 * r));
    col += neon(r - radius * 0.36, 0.005, 0.29);
    col += pigment(0.43) * bell(27.0 * moon.y) * bell(1.84 * moon.x);
    float flare = length(p + 0.75 * moon) - 0.18;
    col += pigment(0.87) * bell(49.0 * flare) * 0.207;
    col += sunlit * (0.47 + 1.37 * lightReach) * (0.18 + threadLight) * thinAir;
    col += vec3(0.43 * bell(46.2 * moon.y) * bell(0.91 * moon.x));

    col = 0.79 * terrain(col, p, t, vec3(-moon.x, 0.44, 1.0), lightReach);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
