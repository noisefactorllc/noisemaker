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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pathPoint(float a, float t, float side) {
    float x = sin(a);
    float heart = 0.538 * cos(a) - 0.193 * cos(2.0 * a) - 0.082 * cos(3.0 * a) - 0.042 * cos(4.0 * a);
    float pair = 2.0 * side - 1.0;
    float thump = ridge(cos(6.0 * t + 0.75 * pair));
    vec2 lobe = vec2(0.603 * x * x * x, heart + 0.102) * (0.832 + 0.106 * bass + 0.162 * thump);
    lobe = rot(lobe, pair * (0.11 + 0.37 * cos(3.0 * t))) + vec2(pair * (0.42 + 0.31 * sin(3.0 * t)), 0.082 * pair * sin(4.0 * t));
    vec3 q = vec3(lobe, pair * (0.23 * cos(3.0 * t + a) + 0.12));
    q = vec3(q.x, rot(q.yz, 0.49 * sin(2.0 * t) + mid * 0.57));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float side = coord.y;
    float intervals = 48.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
