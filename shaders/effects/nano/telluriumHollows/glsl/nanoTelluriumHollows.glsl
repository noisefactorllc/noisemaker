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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 v = rot(p, -0.63);
    float grain = fbm(v * 13.0);
    float h = 0.09 + 0.12 * grain;
    float a = 0.22 + 0.12 * grain;
    float dye = 0.12;
    for (int i = 0; i < 12; i++) {
        float j = float(i);
        float f = j / 11.0;
        float r = fract(0.59 + 0.75487 * j);
        float sway = drive * sin(t + 6.2 * r);
        vec2 base = vec2((fract(0.12 + 0.38196 * j) - 0.5) * 3.53, 0.93 - f * 1.52 + 0.31 * r + 0.165 * sway);
        vec2 q = rot(v - base, 0.51 * (r - 0.5) + 0.081 * sway) / (0.129 + 0.226 * f + 0.108 * (r - 0.46));
        float localTilt = 0.31 + 0.25 * r + 0.103 * sway;
        q.y += 0.087 * (grain - 0.5);
        q.x += 0.014 * (grain - 0.5);
        float ty = q.y / localTilt;
        float u = abs(q.x);
        float hex = max(abs(ty), 0.866 * u + 0.5 * abs(ty));
        float hull = max(ty, 0.866 * u + 0.5 * max(ty, 0.0)) - 0.9;
        float d = max(u - 1.038, hull);
        float bore = smoothstep(0.0, 0.045, 0.27 + 0.48 * shape - hex);
        float wall = 1.0 - smoothstep(0.88, 0.92, hex);
        float innerWall = bore * smoothstep(-0.12, 0.53, ty);
        float rim = pulse(hex * 26.0);
        float seam = pulse(q.y * (9.1 + 4.3 * r) + 1.48 * u + 2.139 * grain - 1.146 * sway);
        float shoulder = 1.0 - smoothstep(0.52, 0.552, u);
        float z = 0.25 + 0.56 * f + 0.055 * r - 0.08 * u + 0.059 * wall - 0.158 * bore + 0.088 * innerWall + 0.015 * rim * wall + (1.0 - wall) * (0.012 * seam + 0.052 * shoulder);
        float aa = max(0.014, 3.2 * px());
        float k = smoothstep(-aa, aa, -d);
        h = mix(h, z, k);
        a = mix(a, (0.416 - 0.113 * u + 0.142 * r + wall * (0.22 + 0.074 * rim) + 0.124 * shoulder + 0.072 * seam) * (1.0 - 0.91 * bore + 0.49 * innerWall), k);
        dye = mix(dye, 0.23 + 0.41 * f + 0.22 * wall, k);
    }
    return vec4(h, a, dye, 0.33);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 2.451;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 1.08) * drive;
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
