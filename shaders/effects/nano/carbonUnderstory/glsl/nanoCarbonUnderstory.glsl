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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.47);
    float wav = noise2(q * vec2(1.42, 1.22));
    q.x += 0.37 * sin(1.33 * q.y + 0.6 * q.x + 0.6 * drive * cos(t)) + 0.14 * wav;
    vec4 sheet = vec4(0.12, 0.33, 0.27, 0.64);
    for (int i = 0; i < 7; i++) {
        float j = float(i);
        float u = q.x + 0.16 * j + 0.062 * sin(j + q.y * 2.17);
        float spread = (0.13 + 0.32 * shape) * sin(q.y * 2.44 + j * 1.93 + 0.6 * drive * sin(t + j));
        float tuft = cell((u + spread) / 0.91);
        float bend = 0.13 * sin(8.1 * q.y + 29.8 * u + 4.1 * j) + 0.11 * sin(19.0 * q.y + j);
        float b = 9.3 * tuft + bend;
        float id = floor(b + 0.5);
        float varZ = hash21(latticeCell(vec2(id, j)));
        float d = abs(cell(b)) / (0.132 + 0.276 * varZ);
        float cap = sqrt(max(0.0, 1.0 - d * d));
        float tip = q.y - 0.27 - 0.98 * varZ + 0.51 * cos(3.18 * j + q.x);
        d = length(vec2(d, 19.3 * max(0.0, tip + 0.047)));
        float aa = min(0.72, 0.084 + 25.6 * px());
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
        float height = 0.132 + 0.063 * j + 0.23 * (1.0 - smoothstep(0.0, 0.43, abs(tuft))) + cap * 0.067 + 0.073 * varZ;
        float alpha = cover * smoothstep(0.0, 0.035, height - sheet.x) * (1.0 - smoothstep(0.28, 0.43, abs(tuft)));
        sheet = mix(sheet, vec4(height, 0.278 + 0.151 * varZ + 0.039 * j + 0.064 * cap, 0.52 + 0.39 * cos(2.17 * j), 0.42), alpha);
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
    float track = t + 1.548;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.592) * drive;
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
