#version 300 es
precision highp float;
precision highp int;

uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float motion;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec2 rot(vec2 p, float angleRad) {
    return cos(angleRad) * p + sin(angleRad) * vec2(-p.y, p.x);
}

float hash21(ivec2 id) {
    uint x = uint(id.x) * 1597334677u + uint(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

ivec2 latticeCell(vec2 p) {
    return ivec2(floor(p));
}

float noise2(vec2 p) {
    vec2 a = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float b = mix(hash21(latticeCell(a)), hash21(latticeCell(a + vec2(1.0, 0.0))), u.x);
    float c = mix(hash21(latticeCell(a + vec2(0.0, 1.0))), hash21(latticeCell(a + vec2(1.0))), u.x);
    return mix(b, c, u.y);
}

float fbm(vec2 p) {
    vec2 q = p;
    float value = 0.0;
    float weight = 0.53333333;
    for (int i = 0; i < 4; i++) {
        value += weight * noise2(q);
        q = vec2(q.x * 1.79 - q.y * 1.13, q.x * 1.13 + q.y * 1.79) + vec2(8.4, 4.6);
        weight *= 0.5;
    }
    return value;
}

float smin(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

float smax(float a, float b, float k) {
    return -smin(-a, -b, k);
}

float bell(float x) {
    return exp(-x * x);
}

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.51);
    float f = fbm(q * vec2(2.3, 11.5));
    float v = q.y + 0.09 * sin(3.0 * q.x + drive * cos(t));
    float base = 0.13 + 0.105 * f + 0.04 * cos(31.0 * v + 2.2 * f);
    float k = 0.78 + 0.16 * shape;
    float w = q.x + 0.28 + 0.16 * drive * sin(t);
    float u = w * 1.75 + 0.075 * noise2(q * 14.0);
    float r = length(vec2(max(0.0, u), v));
    float lip = length(vec2(u, v));
    float inner = k * (0.86 - 0.38 * shape);
    float d = smax(r - k, inner - lip, 0.043);
    float axial = sqrt(max(0.0, 1.0 - v * v / (k * k)));
    float wall = 0.51 + 0.293 * axial * (1.0 - smoothstep(-0.27, 0.06, u));
    wall += 0.047 * bell((lip - inner) / 0.078) + 0.051 * f;
    float rim = 1.0 - smoothstep(-0.021, 0.009, d);
    float v2 = v - 0.068 * sin(3.5 * q.x - drive * sin(t));
    float wire = 0.183 + 0.028 * cos(q.x * 9.0 + drive * cos(t));
    float fill = 1.0 - smoothstep(wire - 0.014, wire + 0.009, abs(v2));
    float rib = 0.5 + 0.5 * sin(131.0 * v2 + 1.59 * sin(4.42 * q.x) + 0.64 * f);
    float core = 0.393 + 0.176 * smoothstep(-0.19, 0.56, u) + 0.013 * rib + 0.125 * sqrt(max(0.0, 1.0 - v2 * v2 / (wire * wire)));
    float cut = smoothstep(-0.2, -0.05, u);
    float cavity = 0.238 * (1.0 - smoothstep(inner - 0.09, inner, lip));
    vec4 sheet = vec4(base, 0.4 + 0.14 * f - cavity * 0.76, 0.11, 0.78);
    float hole = 1.0 - smoothstep(inner, inner + 0.035, lip);
    float bore = 0.24 + 0.102 * lip / inner + 0.021 * f + 0.031 * v;
    float shade = 0.33 + 0.215 * (lip / inner) * pulse(2.17 * v + 1.72);
    sheet = mix(sheet, vec4(bore, shade, 0.32, 0.2), hole);
    sheet = mix(sheet, vec4(core, 0.79 + 0.091 * rib - cavity, 0.88, 0.35), fill);
    return mix(sheet, vec4(wall, 0.51 + 0.17 * cut + 0.159 * axial, 0.26 + 0.18 * f, 0.6), rim * (1.0 - smoothstep(-0.05, 0.23, u) * fill));
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 2.322;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.16) * drive;
    vec4 surface = specimen(p, t, drive);
    float grain = noise2(p * 87.0) - 0.5;
    float grain2 = noise2(p * 187.0) - 0.5;
    float rough = surface.w * (grain + 0.52 * grain2);
    surface.x += 0.007 * rough;
    surface.y *= 1.0 + 0.27 * rough;
    return clamp(surface, vec4(0.0), vec4(1.0));
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
