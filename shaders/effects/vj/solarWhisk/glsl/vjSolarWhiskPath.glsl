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
    float h = 7.0 * a + 4.0 * t;
    float open = 0.5 + 0.5 * cos(4.0 * t);
    vec2 arms = rot(vec2((0.52 + 0.249 * open + 0.092 * bass) * cos(h), 0.438 - 0.24 * open), a + mid + t);
    vec3 q = vec3(arms, (0.64 - 0.27 * open) * sin(h));
    q = vec3(q.x, rot(q.yz, 0.55 + 0.57 * sin(2.0 * t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 103.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
