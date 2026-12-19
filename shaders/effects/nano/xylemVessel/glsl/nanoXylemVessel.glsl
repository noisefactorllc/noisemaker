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

float bell(float x) {
    return exp(-x * x);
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
    vec2 q = rot(p, 0.63);
    float sway = 0.22 * drive * sin(t + q.y);
    q.x += 0.14 * sin(1.67 * q.y + sway) + sway;
    float vessel = q.x / 1.25;
    float v = cell(vessel);
    float flute = sqrt(max(0.0, 1.0 - 4.0 * v * v));
    float band = floor(vessel + 0.5);
    float grain = noise2(vec2(q.x * 51.0, q.y * 1.77));
    float shift = 1.43 * hash21(latticeCell(vec2(band, 8.0)));
    float row = (1.764 + 0.161 * sin(band * 1.361)) * q.y + shift + 0.332 * v;
    float indexF = floor(row + 0.5);
    float cambium = noise2(q * vec2(3.76, 8.67));
    vec2 uv = vec2((v + 0.075 * cos(PI * indexF)) * 1.4, cell(row));
    uv.x += 0.057 * (cambium - 0.5);
    float r = length(uv);
    float swell = 0.352 + 0.032 * cos(indexF * 4.27 + band + drive * sin(t));
    float theta = 0.66 * cos(band + indexF) + 0.331 * drive * cos(t + indexF * 0.475);
    vec2 hole = rot(uv, theta);
    hole.y += 0.063 * cos(13.47 * hole.x) * sin(4.16 * indexF);
    float pit = length(hole * vec2(1.0, 2.16)) - (0.118 + 0.134 * shape);
    float cap = 1.0 - smoothstep(swell - 0.124, swell, r);
    float rim = bell((r - swell) * 19.5);
    float dark = 1.0 - smoothstep(-0.062, 0.022, pit);
    float h = 0.291 + 0.206 * flute + 0.034 * grain * (1.0 - 0.89 * cap) + 0.191 * cap + 0.093 * rim - 0.299 * dark;
    h += 0.016 * cos(84.0 * r) * cap + 0.047 * cos(band * 2.36);
    return vec4(h, 0.456 + 0.154 * grain + 0.078 * cambium + 0.143 * cap - 0.38 * dark, 0.182 + 0.48 * cap + 0.23 * rim, 0.57);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 0.903;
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
