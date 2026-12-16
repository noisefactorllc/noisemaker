#version 300 es
precision highp float;
precision highp int;

uniform vec2 fullResolution;
uniform vec2 tileOffset;
uniform float time;
uniform float zoom;
uniform float angle;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hue;
out vec4 fragColor;

const float TAU = 6.28318530718;

float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 v = p * 0.88 + vec2(0.34 * sin(t), 0.49 * cos(t)) * travelAmount();
    vec2 skew = vec2(v.x - 0.577350269 * v.y, v.y * 1.15470054);
    vec2 q = fract(skew);
    float side = step(1.0, q.x + q.y);
    q = abs(q - vec2(side));
    vec3 bary = vec3(q.x, q.y, 1.0 - q.x - q.y);
    float a = 0.0;
    float w = px() * 1.04;
    float border = 10.0;
    float rank = 0.0;
    for (int i = 0; i < 5; i++) {
        float edge = min(min(bary.x, bary.y), bary.z);
        border = min(border, edge / w);
        float largest = max(max(bary.x, bary.y), bary.z);
        if (largest < 0.5) { break; }
        a = a * 0.44 + dot(step(vec3(0.5), bary), vec3(1.3, 3.9, 6.2));
        bary = 2.0 * bary - step(vec3(0.5), bary);
        w *= 2.0;
        rank += 1.0;
    }
    if (rank < 5.0) { bary = vec3(1.0) - 2.0 * bary; }
    float plate = min(min(bary.x, bary.y), bary.z);
    float pulseHeight = pulse(2.0 * t + a + rank + side);
    float vCut = 0.061 + 0.113 * shape;
    vec3 base = mix(vec3(0.19, 0.029, 0.36), vec3(0.089, 0.61, 0.97), pulseHeight);
    vec3 face = 1.0 - smoothstep(vec3(plate), vec3(plate + 0.018), bary);
    float light = dot(face, cos(vec3(0.0, 2.094395, -2.094395) + vec3(t + a)));
    base *= 0.77 + relief * (0.54 * light + 0.74 * plate);
    base += vec3(0.94, 0.41, 0.14) * bell(38.0 * (plate - vCut)) * relief / (1.0 + 0.36 * rank);
    base *= 0.27 + 0.73 * smoothstep(0.0, 1.6, border);
    return base;
}

void main() {
    vec2 p = (2.0 * (gl_FragCoord.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -angle * TAU), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * hue;
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
