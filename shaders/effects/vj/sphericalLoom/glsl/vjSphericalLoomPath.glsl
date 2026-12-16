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
    float lat = (1.064 + 0.303 * sin(4.0 * t)) * sin(5.0 * a + 3.0 * t);
    float r = (0.77 + 0.072 * bass) * cos(lat);
    vec3 q = vec3(r * cos(a + mid + 2.0 * t), 0.799 * sin(lat), r * sin(a + mid + 2.0 * t));
    q = vec3(q.x, rot(q.yz, 0.48 * cos(3.0 * t)));
    float perspective = 3.3 / (3.3 - q.z);
    return vec3(q.xy * perspective, q.z);
}

void main() {
    float t = TAU * fract(time + phase);
    vec2 coord = floor(gl_FragCoord.xy);
    float intervals = 108.0;
    float u = min(coord.x, intervals) / intervals;
    float angle = TAU * u;
    fragColor = vec4(pathPoint(angle, t), 1.0);
}
