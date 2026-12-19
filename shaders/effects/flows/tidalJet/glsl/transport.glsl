#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform float phase;
uniform float motion;
uniform float rotation;
uniform float width;
uniform float swirl;
uniform float dyeDecay;
uniform float inputDye;
uniform bool resetState;
uniform int seed;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
uniform sampler2D predictionTex;
uniform sampler2D forceTex;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float cycle() {
    float a = phase + 0.137 * float(seed - 1);
    if (motion > 0.0) { a += time; }
    return TAU * fract(a);
}

vec2 rotateFrame(vec2 p, float a) {
    return p * cos(a) + vec2(-p.y, p.x) * sin(a);
}

// The two nozzles inject on opposite sides of the shear layer.
vec2 nozzle(float side, float t) {
    return side * vec2(0.305 + 0.071 * sin(t - 0.73 * side), 0.086 + 0.109 * sin(2.0 * t + 0.82 * side));
}

vec2 jetAxis(float side, float t) {
    return -side * rotateFrame(vec2(1.0, 0.0), 0.12 + 0.39 * sin(3.0 * t - 0.9 * side));
}

vec2 nozzleCoord(vec2 q, vec2 axis) {
    return vec2(dot(q, axis), dot(q, vec2(-axis.y, axis.x)));
}

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
vec2 flowAt(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec2 first = mix(texelFetch(velocityTex, a, 0).xy, texelFetch(velocityTex, ivec2(b.x, a.y), 0).xy, f.x);
    vec2 last = mix(texelFetch(velocityTex, ivec2(a.x, b.y), 0).xy, texelFetch(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

// Reconstruct the collocated transport velocity from the staggered faces.
// The implicit west and south faces have zero normal velocity.
vec2 displacement(vec2 uv) {
    vec2 size = vec2(textureSize(velocityTex, 0));
    vec2 p = uv * size;
    float x = flowAt(p - vec2(0.5, 0.0), size).x;
    float y = flowAt(p - vec2(0.0, 0.5), size).y;
    return vec2(x, y) * min(p, vec2(1.0)) * motion / size;
}

vec3 predictedInk(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec3 first = mix(texelFetch(predictionTex, a, 0).rgb, texelFetch(predictionTex, ivec2(b.x, a.y), 0).rgb, f.x);
    vec3 last = mix(texelFetch(predictionTex, ivec2(a.x, b.y), 0).rgb, texelFetch(predictionTex, b, 0).rgb, f.x);
    return mix(first, last, f.y);
}

vec2 roll(vec2 q, vec2 pivot, float radius, float spin) {
    vec2 arm = q - pivot;
    float turn = spin * exp(-dot(arm, arm) / (radius * radius));
    return pivot + rotateFrame(arm, turn);
}

// Start with folded membranes of cobalt, amber and suspended pearl.
// Only the initial concentration is prescribed. Later motion is advection.
vec3 initialInk(vec2 q, float t) {
    float turn = 0.42 + 0.91 * swirl;
    vec2 p = roll(q, vec2(-0.338, -0.112), 0.091, 3.7 * turn);
    p = roll(p, vec2(0.328, 0.132), 0.128, -4.9 * turn);
    p = roll(p, vec2(-0.157, 0.063 + 0.025 * cos(t)), 0.203, -6.2 * turn);
    p = roll(p, vec2(0.151, -0.043 + 0.031 * sin(t)), 0.168, 5.7 * turn);
    p = roll(p, vec2(0.052, 0.125), 0.076, -3.8 * turn);
    p = roll(p, vec2(-0.034, -0.186), 0.097, 4.3 * turn);
    float ripple = 0.038 * sin(13.0 * p.x + t) + 0.014 * sin(34.0 * p.x + 16.0 * p.y - t);
    ripple += 0.0036 * sin(89.0 * p.x - 54.0 * p.y + 3.0 * t);
    float r = (p.y - 0.29 * p.x + ripple) / (0.046 + 0.127 * width);
    float w = 1.0 - smoothstep(0.308, 0.574, abs(p.x));
    float folds = 0.47 + 0.53 * cos(15.3 * r + 3.0 * sin(26.0 * p.x + t));
    float curtain = exp(-0.73 * r * r);
    float thread = exp(-182.0 * (abs(r) - 1.12) * (abs(r) - 1.12));
    float pigment = smoothstep(-0.136, 0.148, p.x + 0.132 * r + 0.038 * cos(9.0 * r));
    float fill = curtain * (0.59 + 0.28 * folds) + 0.28 * thread;
    float pearl = 0.49 * thread + 0.17 * curtain * folds * folds;
    return w * vec3(fill * (1.0 - pigment), fill * pigment, pearl);
}

// Bounded MacCormack correction restores thin tendrils lost in the
// bilinear predictor. The donor cell bounds forbid new extrema.
vec3 transportInk(vec2 coord, vec2 size, vec3 here) {
    vec2 uv = coord / size;
    vec2 delta = displacement(uv);
    vec3 predicted = texelFetch(predictionTex, ivec2(coord), 0).rgb;
    vec3 reversed = predictedInk(coord + delta * size, size);
    vec3 corrected = predicted + 0.47 * (here - reversed);
    ivec2 hi = ivec2(size) - ivec2(1);
    ivec2 p = ivec2(floor(coord - delta * size - vec2(0.5)));
    vec3 a = texelFetch(dyeTex, clamp(p, ivec2(0), hi), 0).rgb;
    vec3 b = texelFetch(dyeTex, clamp(p + ivec2(1, 0), ivec2(0), hi), 0).rgb;
    vec3 c = texelFetch(dyeTex, clamp(p + ivec2(0, 1), ivec2(0), hi), 0).rgb;
    vec3 d = texelFetch(dyeTex, clamp(p + ivec2(1), ivec2(0), hi), 0).rgb;
    return clamp(corrected, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}

vec3 injection(vec2 q, float t, float side) {
    vec2 axis = jetAxis(side, t);
    vec2 p = nozzleCoord(q - nozzle(side, t), axis);
    float distanceAlong = p.x / 0.041;
    float r = p.y / (0.009 + 0.069 * width);
    float r2 = distanceAlong * distanceAlong + r * r;
    if (r2 > 8.0) { return vec3(0.0); }
    float flow = exp(-r2) * (0.716 + 0.284 * sin(9.0 * t + 1.8 * side));
    float fine = 0.5 + 0.5 * sin(7.3 * r + 2.7 * sin(13.0 * t + distanceAlong + side));
    float index = 0.5 + 0.5 * side;
    float intensity = (0.038 + 0.196 * fine * fine) * flow;
    return vec3((1.0 - index) * intensity, index * intensity, 0.115 * flow * fine * fine * fine);
}

vec4 renderAt(vec2 coord) {
    vec2 size = vec2(textureSize(dyeTex, 0));
    vec4 here = texelFetch(dyeTex, ivec2(coord), 0);
    float t = cycle();
    vec2 q = rotateFrame((coord - 0.5 * size) / min(size.x, size.y), -rotation * PI / 180.0);
    vec3 dye = vec3(0.0);
    if (resetState || here.a < 0.5) {
        dye = initialInk(q, t);
    } else {
        if (motion <= 0.0) { return here; }
        dye = transportInk(coord, size, here.rgb) * mix(1.0, dyeDecay * 0.01, motion);
    }
    vec3 source = injection(q, t, -1.0) + injection(q, t, 1.0);
    if (inputDye > 0.0) {
        vec3 feed = textureLod(forceTex, coord / size, 0.0).rgb;
        source += inputDye * 0.031 * feed.brg;
    }
    dye += source * motion * (vec3(1.0) - dye);
    return vec4(clamp(dye, vec3(0.0), vec3(1.0)), 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
