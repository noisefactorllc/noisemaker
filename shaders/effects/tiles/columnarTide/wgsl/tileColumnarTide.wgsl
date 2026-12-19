const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> relief: f32;
@group(0) @binding(7) var<uniform> motion: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var<uniform> tileOffset: vec2f;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var scale: f32 = 0.5333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += scale * noise2(q);
        q = vec2f(q.x * 1.72 - q.y * 1.13, q.x * 1.13 + q.y * 1.72) + vec2f(8.4, 4.6);
        scale *= 0.5;
    }
    return value;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn honey(q: vec2f) -> vec4f {
    var v: vec2f = q * vec2f(1.0, 0.57735027);
    var a: vec2f = wrap2(v) * vec2f(1.0, 1.73205081);
    var b: vec2f = wrap2(v - vec2f(0.5)) * vec2f(1.0, 1.73205081);
    var u: vec2f = a;
    if (dot(b, b) < dot(a, a)) {
        u = b;
    }
    return vec4f(u, floor((q - u) * vec2f(2.0, 1.15470054) + vec2f(0.5)));
}
fn hexRad(v: vec2f) -> f32 {
    return max(abs(v.x), dot(abs(v), vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, 0.25) * vec2f(3.37, 4.76) + travelAmount() * vec2f(0.0, 0.32);
    q += 0.136 * vec2f(noise2(q * 1.7), noise2(q * 1.5 + vec2f(9.0)));
    var h: vec4f = honey(q);
    var k: f32 = hash21(vec2i(floor(h.zw)));
    var d: f32 = 0.5 - hexRad(h.xy);
    var grit: f32 = fbm(q * 12.0);
    var tide: f32 = 0.45 * sin(0.92 * q.y + 0.3 * q.x + travelAmount() * 2.74 * cos(t - 0.73 * q.x + 0.43 * sin(2.0 * t + 1.59 * q.y))) + 0.22 * travelAmount() * cos(q.x + 3.0 * t);
    var height: f32 = 0.84 * k + 0.33 * grit + min(d * 3.7, 0.16) - 0.31 - shape + tide;
    var stone: vec3f = mix(vec3f(0.064, 0.088, 0.126), vec3f(0.59, 0.46, 0.35), 0.48 * k + grit * 0.47);
    stone *= 0.29 + 0.79 * smoothstep(0.005, 0.113, d) + 0.15 * noise2(q * 41.0);
    stone += relief * vec3f(0.81, 0.86, 0.89) * bell((d - 0.053) * 43.0) * max(0.0, h.y - h.x + 0.08);
    var face: f32 = 0.5 - hexRad(h.xy + vec2f(0.0, 0.047 + 0.049 * k));
    stone *= 1.0 - 0.68 * relief * aa(face, 0.022);
    var wet: f32 = bell((height - 0.086) * 8.0);
    stone += vec3f(0.42, 0.67, 0.75) * relief * wet * (0.24 + 0.58 * bell((grit - 0.71) * 14.0));
    var water: vec3f = mix(vec3f(0.008, 0.095, 0.132), vec3f(0.09, 0.46, 0.49), smoothstep(-0.71, 0.02, height));
    var foam: f32 = noise2(q * 7.0 + travelAmount() * vec2f(cos(3.0 * t), sin(3.0 * t)));
    water *= 1.0 - 0.52 * relief * bell((d - 0.033) * 29.0);
    water += vec3f(0.84, 0.89, 0.83) * bell((height + 0.083) * 11.0) * foam;
    return mix(water, stone * (0.73 + 0.28 * smoothstep(0.0, 0.21, height)), smoothstep(-0.041, 0.033, height));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * (position.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    var color: vec3f = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted), 1.0); }
    return vec4f(clamp(shifted, vec3f(0.0), vec3f(1.0)), 1.0);
}
