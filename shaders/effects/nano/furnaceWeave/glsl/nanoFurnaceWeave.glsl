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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.71) * vec2(1.94, 2.36);
    q += 0.229 * vec2(cos(1.69 * q.y + drive * cos(t)), sin(1.14 * q.x + drive * sin(t)));
    float ash = fbm(q * 3.1);
    q += vec2(0.087 * (ash - 0.5));
    vec4 sheet = vec4(0.16 + 0.12 * ash, 0.4, 0.52, 0.68);
    for (int i = 0; i < 2; i++) {
        float j = float(i);
        vec2 v = mix(q, q.yx, j);
        float id = floor(v.y + 0.5);
        float x = v.x + 0.09 * drive * cos(t + id * 0.51);
        float roll = cos(PI * (x + id + j));
        float y = cell(v.y);
        float u = y + 0.017 * sin(6.1 * x + id * 1.43);
        float tape = 0.313 + 0.061 * shape + 0.058 * cos(id * 2.43);
        float frequency = 6.22 + 0.92 * sin(2.22 * id + j);
        float filament = cell(u * frequency + 0.08 * sin(6.42 * v.x + 0.8 * id));
        float crest = sqrt(max(0.0, 1.0 - 4.0 * filament * filament));
        float h = 0.374 + (0.136 + 0.119 * shape) * roll + 0.064 * crest + 0.051 * ash;
        h += 0.098 * bell(u / 0.315) + 0.008 * sin(85.0 * u + 2.12 * sin(v.x * 5.41));
        float m = (1.0 - smoothstep(tape, tape + 0.037, abs(u))) * smoothstep(0.0, 0.049, h - sheet.x);
        sheet = mix(sheet, vec4(h, 0.384 + 0.13 * crest + 0.146 * bell(u / 0.319), 0.23 + 0.47 * j + 0.19 * ash, 0.62), m);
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
    float track = t + 5.3535;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 6.048) * drive;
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
