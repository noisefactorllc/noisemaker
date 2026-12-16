#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
out vec4 fragColor;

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

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 4; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Alternate the tumblers. A moving reflected stripe joins each throat to its dial.
    float advance = (12.0 * t + 1.2 * sin(4.0 * t)) / TAU;
    vec2 pivot = vec2(0.181 * cos(2.0 * t), 0.13 * sin(3.0 * t));
    vec2 eye = p - pivot;
    col = pigment(0.142) * (0.018 + 0.31 * bell(length(eye) * 4.4));
    col += vec3(1.48, 0.68, 0.26) * bell(34.0 * length(eye));
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.135, z) * (1.0 - smoothstep(0.8, 1.0, z));
        float side = cos(0.5 * TAU * (7.0 * z + advance));
        float turn = t + 4.2 * z + (0.27 + 0.16 * mid) * sin(3.0 * t + 6.0 * z);
        vec2 plane = rot(eye, turn + 0.37 * side) * exp(4.47 * z - 1.61);
        vec2 q = plane + vec2(0.095 * sin(2.0 * t + 7.0 * z), 0.087 * side);
        float hinge = 0.5 + 0.5 * sin(4.0 * t + 9.0 * z + side);
        float gap = 0.157 + 0.114 * hinge + 0.115 * bass;
        vec2 dial = q - vec2(0.0, 0.194);
        float r = length(dial);
        float a = angleOf(dial);
        float roundCap = r - 0.574 - 0.039 * hinge;
        float slot = box(q + vec2(0.0, 0.577), vec2(gap, 0.58));
        float blend = max(0.0, 0.116 - abs(slot - roundCap));
        float d = min(roundCap, slot) - 2.15 * blend * blend;
        float glint = (4.0 * q.y - 2.0 * q.x) + 1.84 * sin(2.0 * t + 5.0 * z);
        float foil = bell(3.74 * sin(11.0 * d + glint));
        float chrome = 1.0 - smoothstep(0.088, 0.103, abs(d));
        vec3 body = (pigment(0.106) * (0.36 + 0.89 * foil) + vec3(0.78 * foil * foil)) * chrome;
        body += enamel(d + 0.067, 0.024, -0.025, glint) * 0.68;
        body += neon(d - 0.092, 0.005, 0.112) * (0.65 + foil);
        float teeth = cell(32.0 * (a + 0.57 * sin(2.0 * t + side)) / TAU) * 0.138;
        float tick = box(vec2(roundCap - 0.167, teeth), vec2(0.043, 0.01));
        float chase = ridge(cos(3.0 * a - 5.0 * t * side));
        body += neon(tick, 0.009, -0.388) * smoothstep(-0.45, -0.276, q.y) * (0.46 + chase + treble);
        vec2 bolt = vec2(abs(q.x) - gap - 0.158, q.y + 0.788 + 0.143 * hinge);
        float pin = box(bolt, vec2(0.057, 0.132)) - 0.017;
        body += enamel(pin, 0.021, -0.385, glint);
        body += neon(length(bolt), 0.027, -0.426) * (0.56 + 1.4 * hinge);
        float toothBand = abs(roundCap - 0.232) - 0.04;
        float teethMask = smoothstep(-0.28, -0.139, q.y);
        float gears = abs(cell(12.0 * a / TAU + 0.39 * side * sin(2.0 * t)));
        float cut = max(toothBand, (gears - 0.334) * 0.374);
        body += pigment(-0.071) * teethMask * (1.0 - smoothstep(-0.011, 0.003, cut)) * (0.21 + foil);
        body += neon(cut, 0.004, 0.13) * teethMask * (0.17 + 0.74 * chase);
        float groove = ridge(cos(81.0 * d - 3.0 * glint));
        body += vec3(0.35 * groove * foil * chrome);
        vec2 gauge = vec2(48.0 * (a + 0.2 * side) / TAU, 12.0 * roundCap);
        float graduation = cell(gauge.x);
        float flange = abs(roundCap - 0.32) - 0.056;
        float recess = length(vec2(graduation, (flange + 0.056) * 7.0));
        float thread = 0.5 + 0.5 * cos(197.0 * d + 2.0 * sin(18.0 * a));
        body *= mix(1.0, 0.52 + 0.32 * thread, chrome);
        body += pigment(-0.061) * teethMask * (0.3 + 0.27 * glint) * bell(62.0 * flange);
        body += teethMask * (vec3(0.32) + pigment(0.12)) * bell(23.0 * (recess - 0.215)) * (0.28 + 1.44 * foil);
        body += chrome * vec3(1.65) * bell(71.0 * (d + 0.04 * cos(5.0 * a - 2.0 * t)));
        float cover = 1.0 - smoothstep(0.123, 0.18, min(abs(d), pin));
        col *= 1.0 - gate * 0.978 * cover;
        col += gate * (1.25 - 1.08 * z) * body;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((7.0 * z + advance + 0.25) / 12.0) * 12.0);
            vec2 dustGrid = q * 4.6 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.052 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck)) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.67, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.05) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    float specDust = vaporAt(2.76 * eye + vec2(0.17 * sin(2.0 * t), 0.33 * cos(t)));
    col *= 0.65 + 0.51 * specDust;
    col += pigment(-0.045) * bell(5.5 * length(eye)) * specDust * 0.32;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
