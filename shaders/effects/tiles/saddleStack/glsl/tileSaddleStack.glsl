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

const float PI = 3.14159265359;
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

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec3 pattern(vec2 p, float t) {
    vec2 x = 8.41 * rot(p, 0.51);
    vec2 tilt = vec2(cos(t), sin(t)) * travelAmount();
    vec2 ray = 0.036 * x + 0.46 * tilt;
    vec3 rd = normalize(vec3(ray / sqrt(1.0 + 1.82 * dot(ray, ray)), -1.0));
    vec3 ro = vec3(x + tilt, 3.0);
    vec3 col = vec3(0.024, 0.015, 0.08);
    float left = 1.0;
    for (int i = 0; i < 5; i++) {
        float j = float(i);
        vec2 uv = ro.xy - rd.xy * (ro.z + j * 4.0) / rd.z + vec2(PI, 0.0) * j;
        float z = 0.0;
        vec2 q = uv;
        // Solve the ray against a cosine saddle with a bounded gradient.
        for (int k = 0; k < 4; k++) {
            float residual = z - 0.68 * (cos(q.x) - cos(q.y));
            float slope = 1.0 + 0.68 * dot(vec2(sin(q.x), -sin(q.y)), rd.xy / rd.z);
            z -= residual / slope;
            q = uv + rd.xy * (z / rd.z);
        }
        vec3 norm = normalize(vec3(0.68 * sin(q.x), -0.68 * sin(q.y), 1.0));
        float clipD = cos(q.x) + cos(q.y) + 0.31 - 0.91 * shape;
        float key = pulse(j * PI + t);
        vec3 dye = mix(vec3(0.051, 0.34, 0.54), vec3(0.93, 0.23, 0.089), key);
        dye = mix(dye, vec3(0.11, 0.26, 0.48), 1.0 - exp(-0.23 * j));
        vec3 light = normalize(vec3(cos(t + j), sin(t + j), 0.86));
        float spec = pow(max(dot(norm, normalize(light - rd)), 0.0), 32.0);
        float band = bell(14.0 * (clipD - 0.135));
        dye *= 0.43 + 0.72 * max(0.0, dot(norm, light)) + 0.23 * z;
        dye += vec3(0.96, 0.76, 0.42) * relief * (spec + band + 0.36 * bell(27.0 * (clipD - 0.39)));
        float a = aa(-clipD, px() * 8.0);
        col += dye * left * a * exp(-0.23 * j);
        left *= 1.0 - a;
        if (left < 0.002) { break; }
    }
    return col;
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
