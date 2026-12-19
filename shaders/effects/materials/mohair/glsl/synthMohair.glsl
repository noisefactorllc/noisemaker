#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float foldDepth;
uniform float fiberCurl;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float spindleHash(ivec2 ij) {
    uint bits = uint(ij.x) * 1597334677u + uint(ij.y) * 3812015801u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    return float((bits ^ (bits >> 16u)) & 16777215u) / 16777216.0;
}

float spindleNoise(vec2 p) {
    vec2 id = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float a = mix(spindleHash(ivec2(id)), spindleHash(ivec2(id + vec2(1.0, 0.0))), u.x);
    float b = mix(spindleHash(ivec2(id + vec2(0.0, 1.0))), spindleHash(ivec2(id + vec2(1.0))), u.x);
    return mix(a, b, u.y);
}

// A packet of fleece rides a rolled fold. Packets meet where the fold turns under.
vec2 fleeceWarp(vec2 q, vec2 wind) {
    float a = q.x * 1.37 + 0.34 * q.y + 0.86 * wind.x;
    float b = 2.84 * q.x - 0.72 * q.y + 0.66 * wind.y;
    float swell = 0.321 * sin(a) + 0.119 * sin(b);
    return vec2(q.x + 0.061 * cos(q.y * 3.1 + wind.y), q.y + swell);
}

// Return physical elevation, the along-ply coordinate and the roll crest.
vec3 fleeceProfile(vec2 q, vec2 wind) {
    vec2 u = fleeceWarp(q, wind);
    float turn = fract(u.y + 0.5) - 0.5;
    float dome = sqrt(max(0.0, 1.012 - 4.0 * turn * turn));
    float shoulder = smoothstep(0.01, 0.59, dome);
    float twist = 2.44 * turn + 3.5 * turn * turn * turn;
    float ply = twist + 0.579 * u.x + 0.43 * u.y + 0.168 * sin(2.63 * u.x + u.y + wind.x);
    float radius = fract(ply) - 0.5;
    float roll = sqrt(max(0.0, 1.027 - 4.0 * radius * radius));
    float height = (0.395 + 0.54 * (foldDepth - 0.5)) * dome + shoulder * (0.101 * roll + 0.027 * cos(1.64 * u.x - 4.4 * turn + wind.y));
    return vec3(height, ply, dome);
}

vec4 scene(vec2 p, float t) {
    vec2 wind = motion * vec2(sin(t + 0.41 * sin(t)), 0.71 * sin(2.0 * t - 0.46));
    float scaleF = 3.48;
    vec2 q = scaleF * vec2(0.9 * p.x + 0.43589 * p.y, -0.43589 * p.x + 0.9 * p.y);
    q.y += 0.138;
    vec2 u = fleeceWarp(q, wind);
    vec3 profile = fleeceProfile(q, wind);
    float pixel = scaleF / fullResolution.y;
    float eps = max(0.004, 0.78 * pixel);
    float dx = fleeceProfile(q + vec2(eps, 0.0), wind).x - profile.x;
    float dy = fleeceProfile(q + vec2(0.0, eps), wind).x - profile.x;
    vec3 clothN = normalize(vec3(-dx, -dy, eps));
    vec3 light = normalize(vec3(-0.69, 0.77, 0.49 + 0.45 * lighting));
    vec3 halfL = normalize(light + vec3(0.0, 0.0, 1.0));

    // Trace the displaced cloth itself toward a soft light.
    float shade = 0.0;
    float lengthQ = 0.046;
    for (int i = 0; i < 6; i++) {
        vec3 ray = vec3(q, profile.x + 0.015) + lengthQ * light;
        float hit = fleeceProfile(ray.xy, wind).x - ray.z;
        shade = max(shade, smoothstep(-0.07, 0.37, hit / lengthQ));
        lengthQ *= 1.737;
    }

    float mottling = spindleNoise(vec2(1.38 * u.x, profile.y * 2.79));
    float blackFleck = spindleNoise(vec2(3.11 * u.x, profile.y * 25.1 + 0.44 * mottling));
    float fluff = spindleNoise(vec2(11.0 * u.x, profile.y * 42.0));
    float groove = cos(TAU * (6.0 * profile.y + 0.53 * mottling));
    float plied = 0.75 * blackFleck + 0.25 * fluff;
    float blendF = 0.49 + 0.247 * sin(1.3 * u.x + 1.03 * u.y + 0.38) + 0.23 * cos(3.1 * u.y - 0.53 * u.x);
    vec3 dye = mix(vec3(0.334, 0.145, 0.303), vec3(0.893, 0.361, 0.237), blendF);
    dye = mix(dye, vec3(0.992, 0.718, 0.451), 0.49 * smoothstep(0.47, 0.94, mottling));
    float lightF = max(0.0, dot(clothN, light)) * (1.0 - 0.79 * shade);
    float cavity = 0.339 + 0.661 * smoothstep(0.13, 0.847, profile.z);
    float nap = 0.238 + 0.44 * detail;
    float grain = 0.905 + nap * (0.789 * (plied - 0.42) + 0.13 * groove);
    vec3 cool = vec3(0.33, 0.355, 0.537);
    vec3 warm = vec3(1.0, 0.873, 0.78);
    vec3 bounced = (0.64 + 0.426 * profile.z) * cool;
    vec3 color = dye * grain * cavity * (bounced + lightF * warm * (0.65 + 0.691 * lighting));

    // Curved, tapered hairs rise off the plies. The lowest coat follows
    // the twist. Loose outer hairs arc across it and cast a small shadow.
    float height = profile.x;
    for (int i = 0; i < 6; i++) {
        float coat = float(i) * 0.2;
        float loose = smoothstep(0.29, 1.0, coat);
        float spacing = mix(17.0, 8.0, loose);
        float along = u.x * (1.45 + 0.29 * sin(14.0 * coat)) + 12.31 * coat;
        float comb = u.y - 0.237 * u.x * cos(coat * 8.71) + 0.048 * sin(4.62 * u.x + 14.3 * coat + wind.y);
        float across = mix(0.296 * profile.y, comb, loose) * spacing + 34.26 * coat;
        vec2 lattice = vec2(along, across);
        vec2 id = floor(lattice);
        vec2 cell = fract(lattice) - vec2(0.5);
        float h0 = spindleHash(ivec2(id + vec2(3.0, 67.0)));
        float h1 = spindleHash(ivec2(id + vec2(53.0, 12.0)));
        float phaseF = TAU * h1 + motion * sin(t - 2.8 * u.x + 0.39 * coat) * (0.23 + loose) + 6.72 * cell.x;
        float hook = (0.15 + 0.272 * (fiberCurl - 0.5)) * sin(phaseF) + (h0 - 0.5) * (0.24 + 0.36 * cell.x);
        float distanceF = (cell.y - hook) / spacing;
        float span = 1.0 - smoothstep(0.247 + 0.13 * h1, 0.496, abs(cell.x));
        span *= 1.0 - smoothstep(0.412, 0.5, abs(cell.y));
        float radius = (0.0032 + 0.0049 * h1) * (1.21 - 0.58 * loose) * span;
        float wing = max(pixel * 1.28, 0.0013);
        float coverage = (1.0 - smoothstep(radius - wing, radius + wing, abs(distanceF))) * span;
        float liftF = (0.018 + coat * 0.122) * (0.28 + h0) * span;
        float castF = abs(distanceF + 0.36 * liftF);
        float shadowF = (1.0 - smoothstep(0.0, radius + wing + 0.212 * liftF, castF)) * span;
        color *= 1.0 - 0.19 * shadowF;
        float radial = clamp(distanceF / (radius + 0.74 * wing), -1.0, 1.0);
        float crest = sqrt(max(0.0, 1.0 - radial * radial));
        float tilt = 0.29 * cos(coat * 8.71) + 0.141 * cos(phaseF) - 0.264 * cos(q.x * 1.37 + 0.34 * q.y + 0.86 * wind.x);
        vec3 fiberN = normalize(vec3(-tilt * radial, radial, crest) + clothN * 0.434);
        float scatter = max(0.0, dot(light, fiberN)) * (1.0 - 0.62 * shade);
        float sheen = max(0.0, dot(halfL, fiberN));
        sheen *= sheen;
        sheen *= sheen;
        vec3 filament = mix(dye, vec3(0.98, 0.719, 0.594), h1 * h1 * 0.469);
        filament *= 0.67 + 0.32 * h0 + 0.09 * fluff;
        filament *= (bounced + scatter * warm * (0.78 + 0.57 * lighting)) * (cavity + 0.176 * loose);
        filament += warm * sheen * sheen * (0.13 + 0.24 * lighting) * (1.0 - 0.64 * shade);
        float alpha = coverage * (0.19 + 0.78 * detail);
        color = mix(color, filament, alpha);
        height = mix(height, profile.x + liftF + radius * crest, alpha);
    }
    color = color / (vec3(0.781) + 0.425 * color);
    if (nmExtendedColor) { return vec4(color, clamp(0.692 - 0.53 * height, 0.0, 1.0)); }
    return vec4(clamp(color, vec3(0.0), vec3(1.0)), clamp(0.692 - 0.53 * height, 0.0, 1.0));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
