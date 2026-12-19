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

float bell(float x) {
    return exp(-x * x);
}

float pulse(float x) {
    return 0.5 + 0.5 * cos(x);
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
    vec2 q = rot(p - vec2(0.31, -0.22), -0.41 + 0.11 * drive * sin(t));
    q.y *= 1.31 + 0.15 * drive * sin(t);
    float r = length(q);
    float a = atan(q.y, q.x + 0.00001);
    float fleck = fbm(p * 5.1);
    vec2 under = rot(p + vec2(1.38, -0.84), 0.61) * vec2(1.0, 1.23);
    float rs = length(under);
    float holes = bell(7.4 * cell(rs * 12.0)) * pulse(74.0 * atan(under.y, under.x + 0.00001));
    float back = 0.084 + 0.11 * fleck + 0.032 * noise2(p * 23.0) + (0.165 - 0.084 * holes) * smoothstep(0.0, 0.078, 0.95 - rs);
    float rr = r + 0.004 * noise2(q * 7.0) + 0.011 * drive * sin(5.0 * a + t) * smoothstep(0.18, 1.37, r);
    float row = rr * 11.4;
    float rn = max(1.0, floor(row + 0.5));
    float divisions = 6.0 * rn;
    float lane = a * divisions / TAU + 0.14 * row + 0.1 * sin(a * 6.0);
    float radius = 0.185 + 0.17 * shape + drive * 0.044 * cos(8.0 * r - t);
    vec2 sub = vec2(cell(row), cell(lane));
    float pore = length(sub);
    float crossbar = bell(7.0 * cell(0.5 * lane)) * bell(6.0 * cell(row + 0.5));
    float localAperture = clamp(px() * 7.42, 0.049, 0.201);
    float hole = (1.0 - smoothstep(radius - localAperture, radius + localAperture, pore)) * smoothstep(0.1, 0.18, r) * (1.0 - smoothstep(1.28, 1.31, r));
    float rowGap = 1.0 - smoothstep(0.38, 0.495, abs(sub.x));
    float waffle = bell(13.0 * (pore - radius - 0.03)) * rowGap;
    hole *= rowGap;
    crossbar *= rowGap;
    float rosette = bell(7.0 * r) * (0.51 + 0.31 * pulse(a * 7.0));
    float mantle = bell(7.7 * (r - 1.22));
    float cap = 0.517 - 0.096 * q.y + 0.157 * (1.0 - min(1.0, r * r * 0.52)) + 0.11 * rosette + 0.049 * mantle;
    float lip = bell(33.0 * (rr - 1.37));
    float reed = mix(pulse(a * 156.0), 0.5, smoothstep(0.008, 0.034, px()));
    float spine = bell(54.0 * (rr - 1.435)) * (0.32 + 0.68 * reed);
    float field = cap - 0.151 * hole + 0.031 * waffle + 0.012 * crossbar + 0.089 * lip + 0.05 * spine;
    float body = 1.0 - smoothstep(1.427, 1.483, rr + 0.02 * (1.0 - reed));
    float high = mix(back, field, body);
    return vec4(high, mix(0.27 + fleck * 0.19, 0.72 - 0.33 * hole + 0.13 * lip - 0.09 * q.y - 0.09 * mantle, body), 0.22 + 0.48 * body + 0.17 * pulse(6.0 * a), 0.59 - 0.34 * body);
}

vec4 renderAt(vec2 coord) {
    float t = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    float drive = motion;
    if (motion == 0.0) { drive = 0.75; }
    vec2 uv = (2.0 * coord - fullResolution) / fullResolution.y;
    vec2 q = uv + uv * (0.012 * dot(uv, uv));
    float track = t + 1.935;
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
