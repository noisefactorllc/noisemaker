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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p - vec2(-0.625, 0.22), -0.348);
    q.y *= 1.47;
    float n = fbm(q * 7.0);
    float r = length(q);
    float a = atan(q.y, q.x + 0.00001);
    float contour = r + 0.09 * n + 0.067 * sin(3.0 * a + 1.5 * r) * smoothstep(0.0, 0.68, r);
    float path = contour * (6.9 - 3.5 * shape) + a / TAU + drive * 0.335 * sin(t + r * 3.0);
    float stepHeight = fract(path);
    float cap = smoothstep(0.036, 0.25, r);
    float seam = bell(11.0 * cell(path));
    float rim = bell(8.0 * cell(path + 0.126));
    float dome = 0.331 + 0.329 * bell(r * 0.812);
    vec2 w = rot(q, 0.36) * 11.37 + 0.823 * vec2(n, noise2(q * 5.41));
    float id = floor(w.y);
    w.x += 0.48 * id + hash21(latticeCell(vec2(id, 55.0)));
    float plate = smin(0.5 - abs(cell(w.x)), min(fract(w.y), 1.0 - fract(w.y)), 0.135);
    float tablet = smoothstep(0.038, 0.17, plate);
    float grit = hash21(latticeCell(vec2(floor(w.x + 0.5), id)));
    float z = dome + cap * (0.073 * stepHeight - 0.035 * seam + 0.049 * rim) + 0.041 * tablet * grit + 0.044 * n;
    return vec4(z, 0.457 + 0.101 * tablet + 0.174 * rim * cap + 0.16 * dome - 0.134 * seam * cap, 0.21 + 0.34 * n + 0.31 * cap * stepHeight, 0.097 + 0.45 * seam + 0.16 * n);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.4825;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 3.024) * drive;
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
