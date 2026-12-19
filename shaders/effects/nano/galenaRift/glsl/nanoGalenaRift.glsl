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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.53);
    float grit = fbm(q * 9.0);
    float shiftY = floor(5.1 * q.x) / 5.1;
    float bank = 0.28 * sin(shiftY * 3.48) + 0.069 * drive * sin(t + 2.41 * shiftY);
    float fault = 0.086 * drive * cos(t - 1.92 * shiftY);
    q.y -= bank + 0.037 * grit;
    float d = abs(q.y) - 0.112 - 0.183 * shape - fault;
    float h = 0.072 + 0.152 * grit;
    float a = 0.18 + 0.13 * grit;
    float dye = 0.08;
    for (int i = 0; i < 5; i++) {
        float j = float(i);
        float scaleJ = 1.65 + j * 1.24;
        float x = (q.x + 0.41 * fault * sign(q.y)) * scaleJ + 3.1 * j;
        float r = hash21(latticeCell(vec2(floor(x), 2.0 * j + sign(q.y))));
        float sway = drive * sin(t + 2.12 * j + r);
        float y = d - 0.166 * j + 0.187 * r + 0.068 * sway;
        float breakY = fract((4.1 + 1.24 * r) * y + 0.063 * grit);
        breakY -= smoothstep(1.0 - clamp(px() * 6.9, 0.043, 0.231), 1.0, breakY);
        float bevel = min(y, (0.5 - abs(cell(x - 0.5))) / scaleJ);
        float lip = smoothstep(0.0, 0.017 + 0.033 * r, bevel);
        float z = 0.264 + j * 0.111 + 0.109 * r + 0.059 * lip + 0.049 * sway + 0.027 * breakY;
        float k = smoothstep(-0.009, 0.009, y) * smoothstep(-0.016, 0.016, z - h);
        h = mix(h, z + 0.033 * grit, k);
        a = mix(a, 0.229 + 0.286 * r + 0.19 * lip + 0.12 * grit + 0.117 * breakY, k);
        dye = mix(dye, 0.29 + 0.22 * sign(q.y) + 0.29 * r, k);
    }
    return vec4(h, a, dye, 0.64);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 2.064;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.104) * drive;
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
