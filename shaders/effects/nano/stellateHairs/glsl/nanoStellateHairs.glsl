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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 u = rot(p, 0.57);
    float veins = bell(8.0 * cell(u.x * 2.4 + 0.19 * sin(u.y * 4.5)));
    float fine = fbm(13.0 * p);
    float high = 0.09 + 0.08 * veins + 0.19 * fine;
    float dye = 0.19 + 0.1 * veins;
    float albedo = 0.29 + 0.21 * fine;
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        vec2 c = vec2(-1.39 + 1.05 * k, sin(k * 3.7 + 1.45) * 0.58);
        vec2 q = p * 0.82 - c;
        q.y *= 1.108 + 0.194 * cos(k);
        float r = length(q);
        float arms = 8.0 + 2.0 * k;
        float a = atan(q.y, q.x + 0.00001) + 0.45 * k;
        float torsion = 0.173 * sin(3.3 * r + k + 0.721 * drive * sin(t)) + 0.085 * sin(2.0 * a);
        float ray = cell((a + torsion) * arms / TAU) * TAU / arms;
        float b = a + torsion - ray;
        float span = 0.834 + 0.223 * sin(3.0 * b + k) + 0.151 * drive * cos(2.0 * b + t);
        float x = r / span;
        float v = r * ray;
        float band = bell(7.4 * cell(12.0 * r + 0.33 * sin(3.0 * b)));
        float width = 0.0091 + (0.033 + 0.04 * shape + 0.006 * band) * (1.0 - clamp(x, 0.0, 1.0));
        float d = smin(smax(abs(v) - width, r - span, 0.021), r - 0.181, 0.053);
        float falloff = 1.0 - smoothstep(0.06, 0.22, r);
        float arbor = 0.393 + 0.079 * k + 0.093 * sin(3.1 * x) + 0.077 * cos(2.0 * b) * (1.0 - falloff);
        float chord = sqrt(max(0.0, 1.0 - v * v / (width * width)));
        float boss = bell((r - 0.136) * 25.0);
        float knob = bell(r * 12.0);
        float z = arbor + (0.087 * chord + 0.018 * band) * (1.0 - falloff) + 0.183 * falloff + 0.048 * boss + 0.056 * knob + 0.024 * fine;
        float mask = smoothstep(-0.005 - 0.56 * px(), 0.013 + 0.77 * px(), -d) * smoothstep(-0.011, 0.021, z - high);
        high = mix(high, z, mask);
        dye = mix(dye, 0.72 + 0.17 * falloff - 0.08 * k, mask);
        albedo = mix(albedo, 0.324 + 0.134 * fine + 0.236 * chord + 0.049 * band + 0.071 * boss + 0.121 * knob, mask);
    }
    return vec4(high, albedo, dye, 0.42 + 0.33 * fine);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 4.644;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.752) * drive;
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
