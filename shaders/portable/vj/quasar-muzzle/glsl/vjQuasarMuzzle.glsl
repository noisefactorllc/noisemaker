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

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float advance = (10.0 * t + 1.59 * sin(3.0 * t)) / TAU;
    vec2 eye = p - vec2(0.16 * cos(2.0 * t), 0.14 * sin(3.0 * t));
    float flash = ridge(cos(4.0 * t));
    vec2 jet = rot(eye, t + 0.36 * sin(2.0 * t));
    float streak = bell(62.0 * jet.y) * bell(2.3 * jet.x);
    col = pigment(-0.223) * (0.046 + 0.47 * bell(4.3 * length(eye)));
    col += (vec3(0.62) + pigment(-0.33)) * (0.65 + flash) * bell(16.2 * length(eye));
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.14, z) * (1.0 - smoothstep(0.795, 1.0, z));
        float side = cos(0.5 * TAU * (7.0 * z + advance));
        float shift = sin(3.0 * t - 7.6 * z);
        float turn = -t + (2.57 + 0.35 * mid) * z + 0.29 * side * shift;
        vec2 q = rot(eye, turn) * exp(4.13 * z - 1.44);
        vec2 v = fold(q, 3.0);
        float d = v.x - 0.658 - 0.074 * bass;
        float split = 0.081 + 0.032 * shift + 0.069 * bass;
        float light = 7.0 * v.y + 3.0 * t - 11.0 * z;
        float spark = ridge(cos(light));
        float tint = 0.181 + 0.051 * side;
        float plate = 1.0 - smoothstep(split - 0.008, split + 0.013, abs(d));
        float chase = ridge(cos(6.7 * v.y - 4.0 * t + 13.0 * z));
        float fins = ridge(cos(54.0 * v.y + 5.2 * d));
        vec3 rail = pigment(-0.145) * plate * (0.185 + 0.247 * fins + 0.71 * spark);
        rail += enamel(d - split, 0.024, tint, light) * (0.59 + spark);
        rail += neon(d + split, 0.01, -0.331) * (0.64 + 0.87 * chase);
        rail += neon(d + 0.037, 0.005, tint - 0.13) * (0.32 + 0.82 * fins);
        float carriage = 0.541 + 0.228 * shift * side;
        vec2 bearing = vec2(d, v.y - carriage);
        float stud = length(bearing);
        float aperture = 0.071 + 0.015 * pulse(light);
        rail *= smoothstep(0.06, 0.126, stud);
        rail += enamel(stud - aperture, 0.032, tint, light);
        rail += neon(stud, 0.023 + 0.009 * treble, -0.349) * (0.69 + 1.16 * spark);
        float shutter = abs(v.y - 0.35) - 0.264;
        float vent = max(shutter, abs(d - split - 0.087) - 0.053);
        float slat = max(vent, 0.049 * cos(58.0 * v.y + 23.0 * d));
        rail += pigment(tint) * (1.0 - smoothstep(-0.013, 0.007, slat)) * (0.19 + 0.66 * chase);
        rail += neon(vent, 0.004, tint + 0.06) * (0.19 + 0.43 * spark);
        float ring = abs(stud - 0.153);
        rail += pigment(-0.312) * bell(ring * 83.0) * (0.26 + fins);
        float trench = d - split - 0.22;
        float seam = abs(cell(8.0 * v.y + 0.38 * side));
        float race = ridge(cos(16.0 * v.y - 6.0 * t + 15.0 * z));
        float tape = (1.0 - smoothstep(0.074, 0.084, abs(trench))) * (1.0 - smoothstep(0.38, 0.43, seam));
        rail += tape * (pigment(-0.136) * (0.086 + race) + pigment(0.22) * 0.53 * bell(140.0 * trench));
        rail += pigment(0.41) * bell(133.0 * (abs(trench) - 0.093)) * (0.18 + 0.56 * race);
        rail *= 0.69 + 0.28 * ridge(cos(150.0 * d));
        float cover = 1.0 - smoothstep(0.021, 0.082, min(abs(d) - split, stud - 0.082));
        col *= 1.0 - gate * 0.962 * max(cover, tape);
        col += gate * (1.25 - 1.046 * z) * rail;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((7.0 * z + advance + 0.25) / 10.0) * 10.0);
            vec2 dustGrid = q * 5.2 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.039 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (length(speck)) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.49, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(-0.343) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + treble) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }
    col += (vec3(0.54) + pigment(-0.289)) * (0.21 + 0.68 * flash + 0.26 * treble) * streak;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
