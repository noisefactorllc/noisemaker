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
    float turn = 7.0 * a + 5.0 * t + 0.5 * TAU * side;
    float r = 0.618 + (0.139 + 0.064 * cos(4.0 * t) + 0.073 * bass) * cos(turn);
    vec3 q = vec3(rot(vec2(r, 0.0), a), (0.212 + mid * 0.146) * sin(turn));
    q = vec3(q.x, rot(q.yz, 0.21 + 0.86 * sin(3.0 * t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float side = coord.y;
    float intervals = 67.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t, side), 1.0);
}
