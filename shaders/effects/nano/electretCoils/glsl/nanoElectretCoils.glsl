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

float cycle() {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
vec4 specimen(vec2 p, float t, float drive) {
    vec2 q = rot(p, -0.47);
    float film = fbm(q * vec2(2.8, 8.49));
    q.y += 0.142 * sin(1.64 * q.x + 0.47 * drive * cos(t)) + 0.028 * film;
    float stepX = 0.371 + 0.413 * shape + 0.092 * drive * sin(t);
    vec4 sheet = vec4(0.087 + 0.215 * film, 0.42, 0.23, 0.7);
    float sx = 0.246;
    float sy = 0.547 + 0.079 * sin(2.2 * q.x + 0.46 * drive * cos(t));
    float slope = stepX / TAU;
    for (int i = -3; i < 4; i++) {
        float id = floor(2.0 * q.x / stepX + 0.5) + float(i);
        float dir = cos(PI * id);
        float x = q.x - 0.5 * id * stepX;
        float y = q.y + 0.026 * sin(2.41 * q.x);
        float a = asin(clamp(y * dir / sy, -1.0, 1.0));
        for (int k = 0; k < 3; k++) {
            vec2 v = vec2(x - slope * a - dir * sx * cos(a), y - dir * sy * sin(a));
            vec2 tangent = vec2(slope - dir * sx * sin(a), dir * sy * cos(a));
            float correction = dot(v, tangent) / max(dot(tangent, tangent), 0.041);
            a = clamp(a + clamp(correction, -0.61, 0.61), -0.5 * PI, 0.5 * PI);
        }
        float dist = length(vec2(x - slope * a - dir * sx * cos(a), y - dir * sy * sin(a)));
        float w = 0.069 + 0.012 * cos(2.0 * a + q.x) + 0.036 * film;
        float z = 0.446 + 0.151 * dir * cos(a) + 0.088 * sqrt(max(0.0, 1.0 - dist * dist / (w * w)));
        z += 0.024 * film + 0.028 * cos(4.0 * a + t) * drive;
        float m = (1.0 - smoothstep(w - 0.014, w + 0.014, dist)) * smoothstep(0.0, 0.039, z - sheet.x);
        sheet = mix(sheet, vec4(z, 0.502 + 0.113 * dir * cos(a) + 0.184 * film, 0.46 + 0.31 * dir * sin(a), 0.39), m);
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
    float track = t + 4.7085;
    vec2 orbit = vec2(0.18 * cos(track), 0.105 * sin(track));
    vec2 p = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.536) * drive;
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
