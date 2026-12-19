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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.36);
    float speck = fbm(11.2 * q);
    float h = 0.075 + 0.15 * speck;
    float dye = 0.0;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        float n = hash21(latticeCell(vec2(k, 4.0)));
        vec2 originXY = vec2((k - 4.0) * 0.41, 0.53 * cos(k * 1.58 + drive * 0.51 * sin(t)));
        vec2 a = q - originXY;
        float u = atan(a.y, a.x + 0.00001) + 0.42 * drive * sin(t + k);
        float sizeR = 0.22 + 0.37 * shape + 0.15 * n;
        float lobe = (0.69 + 0.15 * sin(7.0 * u) + 0.21 * sin(3.0 * u)) * sizeR;
        float d = length(a) - mix(0.65 * sizeR, lobe, smoothstep(0.0, sizeR, length(a))) + (speck - 0.5) * 0.17;
        float z = 0.42 + 0.17 * n - 0.44 * d - 6.2 * max(0.0,d) + 0.08 * speck;
        dye = mix(dye, 0.15 + 0.57 * n, smoothstep(-0.051, 0.051, z - h));
        h = smax(h, z, 0.094);
    }
    vec2 u = q * 15.0 + vec2(speck * 1.4, 1.32 * noise2(q * 17.0));
    float globule = 0.0;
    for (int j = -1; j < 2; j++) {
        for (int i = -1; i < 2; i++) {
            vec2 id = floor(u) + vec2(float(i), float(j));
            float n = hash21(latticeCell(id));
            vec2 r = u - id - vec2(n, hash21(latticeCell(id + vec2(1.0))));
            float bead = sqrt(max(0.0, 0.16 + 0.26 * n - dot(r,r)));
            globule = smax(globule, bead, 0.12);
        }
    }
    return vec4(h + globule * 0.12, 0.18 + 0.28 * globule + 0.21 * speck, dye, 0.82);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.3545;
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
