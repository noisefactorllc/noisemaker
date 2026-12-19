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

float bell(float x) {
    return exp(-x * x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.32) * vec2(1.451, 1.923);
    float bed = fbm(q * 4.8);
    float substrate = 0.21 + 0.117 * cos(2.91 * q.y - 1.37 * q.x + drive * sin(t)) + 0.178 * bed;
    q += 0.449 * vec2(sin(0.87 * q.y), cos(0.77 * q.x + 0.57 * drive * cos(t)));
    vec4 sheet = vec4(substrate, 0.34 + bed * 0.22, 0.13, 0.81);
    for (int j = 1; j >= -1; j--) {
        for (int i = -1; i < 2; i++) {
            vec2 id = floor(q) + vec2(float(i), float(j));
            float r = hash21(latticeCell(id));
            float z = hash21(latticeCell(id + vec2(11.0)));
            float ext = (0.33 + shape * 0.63) * z + 0.062 * z * drive * sin(t + TAU * r);
            vec2 x = q - id - vec2(0.242 + 0.417 * r, 0.241 + 0.313 * z);
            x = rot(x, 0.428 * (z - 0.5));
            x.y -= ext * 0.48;
            float w = 0.323 + 0.181 * r;
            float side = length(vec2(x.x, x.y + clamp(-x.y, 0.0, ext))) - w;
            float rupture = 0.167 * (bed - 0.53) + 0.033 * sin(18.1 * x.x + r * 7.33);
            float tip = length(x * vec2(0.991, 1.0 + 0.244 * r)) - w + rupture;
            side = smin(side + max(0.0, rupture), tip, 0.031);
            float mask = 1.0 - smoothstep(-0.028, 0.014, side);
            float cap = 1.0 - smoothstep(-0.035, 0.015, tip);
            float bevel = 0.05 * bell(tip * 16.0);
            float ridges = 0.014 * sin(x.x * 49.0 + 3.11 * bed + z);
            float h = 0.284 + 0.366 * ext + 0.135 * z + bevel + cap * 0.077;
            h += (1.0 - cap) * (ridges - 0.234 * tip) + 0.103 * bed;
            mask *= smoothstep(-0.031, 0.084, h - substrate);
            sheet = mix(sheet, vec4(h, 0.48 + 0.23 * cap + 0.117 * bed, 0.21 + r * 0.42 + cap * 0.18, 0.73), mask);
        }
    }
    return sheet;
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.0955;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.832) * drive;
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
