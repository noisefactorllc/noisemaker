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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float x = abs(p.x) + 0.16 * sin(4.0 * p.y - 3.0 * t);
    float wave = cell(2.3 * x - 0.17 * cos(6.0 * x - 4.0 * p.y + 3.0 * t) + t / TAU);
    col = pigment(0.68) * (0.056 + 0.45 * bell(2.9 * (x - 0.87))) * (0.49 + 0.88 * bell(13.0 * wave));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = atan(p.y, p.x + 0.000001);
    float spiralFlow = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.688), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.123), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Fluted basalt pillars and hammered gold across the receding halls.
    for (int wall = 0; wall < 3; wall++) {
        float plane = float(wall);
        float run = 0.91 + plane * 0.33 + 0.089 * sin(t + plane);
        float faceX = abs(p.x + 0.127 * cos(t + plane)) - run;
        float slopeX = faceX - (0.161) * p.y * p.y;
        float halfWidth = 0.083 + 0.036 * plane;
        float surface = slopeX / halfWidth;
        float level = p.y * (1.91 - plane * 0.239) + 0.622 * plane + 0.037 * cos(2.0 * t + plane);
        float carving = relief(vec2(surface * 2.47, 16.09 * level));
        float cut = abs(cell(level)) + 0.066 * abs(surface);
        float escarpment = abs(surface) - 0.81 - 0.271 * bell(6.9 * cut) + 0.089 * carving;
        float flute = ridge(cos(13.04 * surface + 0.547 * carving));
        float low = 1.0 / (1.0 + 2.6 * plane);
        vec3 stone = indigo * (0.053 + low * 0.13 + flute * 0.15) * (0.38 + carving);
        stone += bronze * (0.26 + beam + 0.51 * low) * (0.35 * bell(13.7 * (surface + 0.77)) + 0.81 * bell(57.0 * (cut - 0.161))) * carving;
        float crack = bell(26.1 * (carving - 0.69)) * (0.34 + 0.61 * flute);
        stone += bronze * crack * (0.271 + 1.16 * beam) * bell(3.21 * surface);
        col = mix(col, stone, (1.0 - smoothstep(-0.031, 0.047, escarpment)));
    }
    float breath = 0.067 * sin(5.0 * t) + 0.124 * bass;
    float beat = 0.36 * sin(2.0 * t) + 0.276 * mid;
    vec2 braidPoint = p - vec2(0.127 * sin(3.0 * t + 3.8 * min(p.y, 0.31)), 0.103 * cos(3.0 * t));
    vec2 q = vec2(abs(braidPoint.x), braidPoint.y);
    float wind = smoothstep(-0.42, 0.169, q.y);
    float braid = 0.34 * sin(7.6 * q.y - 4.0 * t);
    float neckY = min(q.y, 0.31);
    float axis = mix(braid, 0.702 - 0.26 * neckY + (0.219 + mid * 0.116) * sin(3.0 * neckY + 3.0 * t + beat), wind);
    float taper = smoothstep(-1.01, -0.31, q.y);
    vec2 v = vec2(q.x - abs(axis), q.y - 0.423);
    float hood = 0.093 * taper + (0.174 + 0.51 * breath) * bell(v.y * 4.4);
    float shell = max(abs(v.x) - hood, max(-0.887 - q.y, v.y - 0.338 + 0.83 * abs(v.x)));
    float a = angleOf(v);
    float r = length(v);
    float texturePhase = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    float lace = cell(4.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    float lit = pulse(9.0 * a + t + 3.0 * r);
    vec3 skin = pigment(0.09 * cos(texturePhase)) * (0.26 + 0.52 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    col *= smoothstep(-0.013, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    float inside = 1.0 - smoothstep(-0.033, 0.0, shell);
    float scales = cell(13.0 * v.y + 0.17 * cos(48.0 * v.x) - 2.0 * t / TAU);
    float across = v.x / max(0.033, hood);
    float plates = cell(3.13 * across + 0.47 * cos(39.07 * q.y - t));
    float bevel = bell(9.7 * (abs(plates) + 0.53 * abs(scales) - 0.441));
    float emerald = relief(vec2(5.41 * across, 38.1 * q.y));
    col += inside * (bronze * bevel * (0.076 + 0.73 * emerald) + indigo * (0.33 + 0.73 * treble) * bell(5.11 * (across - 0.48)));
    float mane = smoothstep(0.21, 0.37, q.y) * (1.0 - smoothstep(0.48, 0.73, q.y));
    float feather = abs(v.x) - hood + 0.063 - 0.131 * mane * pulse(69.0 * q.y - 5.0 * t);
    col += neon(feather, 0.009, 0.63) * mane;
    col += neon(scales, 0.058, 0.263) * inside;
    // Shade each ribbon on its own continuous coordinate. Change which one
    // passes in front while they are apart, before the next overlap.
    float front = smoothstep(-0.62, 0.62, cos(7.6 * q.y - 4.0 * t));
    float crossing = (1.0 - smoothstep(-0.402, -0.066, q.y)) * smoothstep(-0.98, -0.644, q.y);
    float right = braidPoint.x - axis;
    float left = braidPoint.x + axis;
    float rightCover = 1.0 - smoothstep(hood, hood + 0.034, abs(right));
    float leftCover = 1.0 - smoothstep(hood, hood + 0.034, abs(left));
    float width = max(0.006, hood);
    vec3 rightSkin = enamel(right, width, 0.144, t + 9.0 * q.y);
    vec3 leftSkin = enamel(left, width, 0.144, t + 9.0 * q.y);
    vec3 nearSkin = mix(leftSkin * leftCover, rightSkin * rightCover, front);
    col = col * (1.0 - crossing * mix(leftCover, rightCover, front)) + crossing * nearSkin;
    vec2 lens = v - vec2(0.054 * cos(3.0 * t), 0.093);
    float iris = length(lens) * 1.11;
    float spoke = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    float pupil = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2(0.016, 0.033)));

    float fork = abs(v.x - 0.021 * cos(9.0 * t)) - 0.29 * (v.y - 0.31);
    col += neon(fork, 0.006, 0.72) * smoothstep(0.312, 0.361, v.y) * (1.0 - smoothstep(0.412, 0.47, v.y)) * pulse(9.0 * t);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
