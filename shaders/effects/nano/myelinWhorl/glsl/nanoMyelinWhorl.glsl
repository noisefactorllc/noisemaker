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

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
}

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, 0.38);
    q += 0.113 * vec2(sin(3.31 * q.y + 0.6 * drive * sin(t)), sin(3.17 * q.x + 0.52 * drive * cos(t)));
    float closest = 6.0;
    float adjacent = 9.0;
    float ringId = 0.0;
    float localTilt = 0.0;
    for (int i = 0; i < 13; i++) {
        float j = float(i);
        float a = j * 2.4;
        float spread = sqrt(0.58 * j);
        vec2 c = spread * vec2(cos(a), sin(a));
        vec2 v = q - c;
        float r = length(v * vec2(0.861, 1.13)) + 0.071 * sin(a);
        adjacent = min(adjacent, max(r, closest));
        if (r < closest) {
            closest = r;
            ringId = j;
            localTilt = atan(v.y, v.x + 0.00001);
        }
    }
    float f = noise2(9.12 * q);
    float tube = 0.112 + 0.067 * sin(ringId * 2.42);
    float a = closest * (6.47 + 8.74 * shape + 1.17 * cos(4.33 * ringId)) + 0.223 * sin(3.0 * localTilt) + 0.31 * f;
    a += 0.551 * drive * cos(t + 2.83 * closest + ringId);
    float shell = pulse(a * TAU);
    float organic = fbm(11.7 * q);
    float mortar = smoothstep(0.001, 0.127, adjacent - closest);
    float rim = smoothstep(tube * 0.63, tube + 0.08, closest);
    float reliefH = 0.397 + 0.146 * sin(ringId * 3.17 + 1.26) + 0.079 * shell - 0.077 * closest + 0.092 * organic;
    reliefH += 0.094 * cos(closest * 13.0 + 0.57 * sin(localTilt * 5.0)) + 0.082 * f;
    float raised = mix(0.143 + organic * 0.079, reliefH, rim);
    return vec4(mix(0.15 + f * 0.046, raised, mortar), 0.371 + 0.129 * shell * rim + 0.154 * mortar, 0.18 + rim * (0.57 + 0.16 * cos(ringId)), 0.56);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 5.031;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.376) * drive;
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
