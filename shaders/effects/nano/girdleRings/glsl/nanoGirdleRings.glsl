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

const float TAU = 6.28318530718;
const float PI = 3.14159265359;

vec2 rot(vec2 p, float angleRad) {
    return cos(angleRad) * p + sin(angleRad) * vec2(-p.y, p.x);
}

float px() {
    return 2.0 / (fullResolution.y * zoom);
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

float bell(float x) {
    return exp(-x * x);
}

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.36);
    q.y += 0.19 * sin(q.x * 1.6 + drive * 0.6 * sin(t)) + 0.16;
    float v = q.y;
    float bend = sqrt(max(0.0, 1.0 - v * v / 0.573));
    float ca = atan(v, 0.69 * bend + 0.001) + 0.133 * drive * cos(t - 0.38 * q.x);
    float offset = q.x - bend * 0.24 + 0.05 * v;
    float gx = offset * 1.73 + 0.17 + drive * 0.22 * sin(t);
    float band = 0.5 - abs(cell(gx));
    float ring = bell((band - 0.088) * 18.0);
    float welt = bell((band - 0.165) * 42.0);
    float lip = shape * 0.08 + 0.043;
    float teeth = pulse(64.0 * ca + 0.48 * sin(9.0 * ca));
    float rimArc = bell(6.4 * cell((q.x + 0.05 * v) * 1.73 + 0.67 + drive * 0.22 * sin(t)));
    float cut = abs(v) - 0.656 - 0.72 * lip * rimArc;
    float net = length(vec2(cell(gx * 8.0), cell(11.5 * ca + 0.5 * pulse(8.0 * PI * gx))));
    float sieve = bell(3.8 * net) * smoothstep(0.16, 0.28, band);
    float plate = 0.368 + 0.296 * bend + lip * (ring + 0.34 * welt) - 0.086 * sieve - 0.039 * q.x;
    float seam = smoothstep(0.009 - px(), 0.051 + px(), band + 0.031 * teeth);
    plate += 0.023 * teeth * ring - 0.11 * (1.0 - seam);
    float grain = fbm(6.0 * p + vec2(5.0, 0.0));
    vec2 w = rot(p, -0.83);
    float side2 = w.y - 0.21 * sin(w.x * 2.3 - drive * sin(t)) + 0.24;
    float rim2 = bell(12.0 * cell(2.48 * w.x - 0.76 * side2 * side2));
    float bed = 0.064 + 0.139 * grain + smoothstep(0.0, 0.076, 0.476 - abs(side2)) * (0.098 + 0.073 * rim2 + 0.079 * bell(4.0 * side2));
    float mask = smoothstep(-0.006, 0.032, -cut);
    return vec4(mix(bed, plate, mask), mix(0.25 + grain * 0.27, 0.48 + 0.17 * ring - 0.22 * sieve + 0.276 * bend - 0.112 * v, mask), 0.12 + (0.49 - 0.19 * welt + 0.12 * bend) * mask, 0.26 + 0.31 * grain);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.935;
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
