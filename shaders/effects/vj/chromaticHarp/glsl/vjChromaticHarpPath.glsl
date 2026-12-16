#version 300 es
precision highp float;

uniform float time;
uniform float phase;
uniform float bass;
uniform float mid;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec3 pathPoint(float a, float t, float side) {
    float s = a / TAU;
    float x = (2.14 + 0.37 * bass + 0.23 * cos(3.0 * t)) * (s - 0.5);
    float bow = 0.18 * sin(5.1 * s - 4.0 * t);
    float y = mix(-0.476 - 0.1 * sin(s * 3.14) + bow, 0.19 + 0.4 * s - bow, side);
    float twist = 2.0 * side - 1.0;
    vec3 q = vec3(x + twist * 0.176 * sin(3.28 * s - 3.0 * t), y, 0.41 * cos(3.56 * s + 3.0 * t + mid) * twist);
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float side = coord.y;
    float intervals = 21.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    if (coord.x >= 22.0) {
        angle = TAU * (coord.x - 22.0) / 17.0;
    }
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
