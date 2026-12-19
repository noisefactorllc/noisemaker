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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 v = p + vec2(0.19, 0.14);
    float ground = fbm(v * 7.0);
    float h = 0.081 + 0.157 * ground;
    float a = 0.36 * ground;
    float dye = 0.12;
    for (int i = 0; i < 3; i++) {
        vec2 q = v;
        if (i == 1) { q = (v - vec2(1.31, 0.5)) * 1.41; }
        if (i == 2) { q = (v + vec2(1.2, -0.72)) * 1.53; }
        float j = float(i);
        float drift = drive * sin(t + 2.06 * j);
        q = rot(q, 1.25 * j + 0.16 * drift);
        float dome = sqrt(max(0.0, 0.94 - dot(q, q)));
        float cluster = 1.0 - smoothstep(0.86, 0.97, length(q));
        float bulk = 0.195 + 0.368 * dome - 0.062 * j + 0.087 * ground;
        float cover = cluster * smoothstep(-0.02, 0.02, bulk - h);
        h = mix(h, bulk, cover);
        a = mix(a, 0.245 + 0.191 * ground, cover);
        vec2 st = (q + vec2(0.112 * drift, 0.058 * drive * cos(t + 2.06 * j))) * (6.0 + 2.1 * (1.0 - dome));
        st.x += 0.24 * sin(1.177 * st.y + j);
        st.y += 0.264 * cos(1.12 * st.x + 0.35 * j);
        for (int n = 0; n < 4; n++) {
            float b = float(n);
            vec2 id = floor(st) + vec2(fract(b * 0.5) * 2.0, floor(0.5 * b));
            float jtr = hash21(latticeCell(id));
            vec2 part = rot(st - id + vec2(jtr - 0.5, fract(17.0 * jtr) - 0.5) * 0.49, 4.0 * jtr);
            float oct = abs(part.x) + abs(part.y) * 1.17;
            float d = max(oct * 0.76, max(abs(part.x), abs(part.y))) - 0.602 + 0.212 * shape - 0.089 * jtr;
            float z = 0.285 + 0.371 * dome + 0.126 * jtr + 0.039 * drift * (0.5 - jtr) - 0.061 * j + 0.116 * max(0.0, 0.92 - oct);
            float aa = max(0.032, 6.94 * px());
            float k = smoothstep(-aa, aa, -d) * smoothstep(-0.018, 0.018, 1.0 - length(id) * 0.129) * smoothstep(-0.015, 0.015, z - h);
            h = mix(h, z, k);
            a = mix(a, 0.36 + 0.193 * jtr + 0.227 * smoothstep(-0.025, 0.026, part.x) + 0.096 * abs(part.y), k);
            dye = mix(dye, 0.2 + 0.65 * jtr, k);
        }
    }
    return vec4(h, a, dye, 0.54);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.8375;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.968) * drive;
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
