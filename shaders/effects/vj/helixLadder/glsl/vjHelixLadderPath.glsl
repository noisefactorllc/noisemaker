#version 300 es
precision highp float;

uniform float time;
uniform float phase;
uniform float bass;
uniform float mid;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

vec3 pathPoint(float a, float t, float side) {
    float twist = a * (2.21 + 0.64 * mid + 0.39 * sin(3.0 * t)) + 4.0 * t + side * 0.5 * TAU;
    float rise = a / TAU - 0.5;
    float bend = 0.29 * sin(1.24 * a - 3.0 * t);
    float broad = 0.31 + 0.137 * bass + 0.065 * cos(a - 4.0 * t);
    vec3 q = vec3(bend + broad * cos(twist), 1.398 * rise, 0.409 * sin(twist));
    q = vec3(rot(q.xy, 0.58 * cos(2.0 * t) + 0.29), q.z);
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float side = coord.y;
    float intervals = 47.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    if (coord.x >= 48.0) {
        angle = TAU * (coord.x - 48.0) / 18.0;
    }
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
