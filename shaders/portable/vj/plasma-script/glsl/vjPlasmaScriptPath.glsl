#version 300 es
precision highp float;

uniform float time;
uniform float phase;
uniform float bass;
uniform float mid;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec3 pathPoint(float a, float t) {
    float bow = 5.0 * a + 3.0 * t + 0.48 * sin(2.0 * a - t);
    float x = 1.19 * cos(a) + (0.28 + 0.114 * mid) * cos(bow);
    float y = 0.34 * sin(a + 0.51 * sin(2.0 * t)) + (0.29 + 0.114 * bass) * sin(bow);
    float z = 0.58 * cos(3.0 * a - 2.0 * t) + 0.26 * sin(bow);
    return vec3(vec2(x, y) * (1.0 + 0.114 * z), z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 80.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
