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

vec3 pathPoint(float a, float t) {
    float height = (0.166 + 0.082 * sin(4.0 * t)) * sin(6.0 * a - 4.0 * t);
    height += (0.26 + 0.211 * bass) * cos(a + 0.644 * sin(3.0 * t));
    vec3 q = vec3(1.32 * sin(a), height, 0.467 * cos(a * 3.0 + 3.0 * t + mid));
    q = vec3(q.x, rot(q.yz, 0.33 * cos(2.0 * t) + mid * 0.5));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 76.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
