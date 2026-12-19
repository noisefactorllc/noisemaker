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

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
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

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var q: vec2f = rot(p, -0.25) * 3.52 + travelAmount() * vec2f(0.38, 0.0);
    var id: vec2f = floor(q);
    var u: vec2f = fract(q) - vec2f(0.5);
    var k: f32 = hash21(vec2i(floor(id)));
    var w: f32 = px() * 3.5;
    var r: f32 = length(u);
    var rim: f32 = 0.264 + 0.153 * shape;
    var e: f32 = r - rim;
    var iron: f32 = min(0.5 - abs(u.x), 0.5 - abs(u.y));
    var grain: f32 = fbm(q * 15.0);
    var col: vec3f = mix(vec3f(0.053, 0.053, 0.08), vec3f(0.42, 0.29, 0.21), grain * grain);
    col *= 0.57 + 0.43 * smoothstep(0.0, 0.052, iron);
    col += vec3f(0.68, 0.51, 0.39) * relief * (bell((e - 0.042) * 93.0) + 0.33 * bell((iron - 0.023) * 123.0)) * (0.5 + u.y - u.x * 0.49);
    var bevel: f32 = smoothstep(-0.1, -0.019, e);
    var halo: f32 = pulse(dot(q, vec2f(0.87, 1.55)) + travelAmount() * (2.82 * sin(2.0 * t - 1.81 * length(id)) + 0.91 * cos(q.x * 0.56 + t)) + bevel * 1.46);
    var dye: vec3f = mix(vec3f(0.25, 0.087, 0.37), vec3f(0.79, 0.54, 0.84), halo);
    dye = mix(dye, vec3f(0.078, 0.49, 0.58), smoothstep(0.81, 0.97, k));
    dye *= 0.74 + 0.21 * grain + 0.17 * k - 0.62 * bevel;
    var ridge: f32 = length(u + vec2f(0.034, -0.042)) - rim * 0.71;
    var focus: vec2f = u + vec2f(0.098 - 0.099 * travelAmount() * sin(t - 1.36 * id.x), -0.126 + 0.061 * travelAmount() * cos(2.0 * t + 1.72 * id.y));
    var spot: f32 = pulse(2.0 * angleOf(u) + 0.5 + travelAmount() * cos(t));
    dye += vec3f(0.97, 0.89, 1.0) * relief * (0.9 * bell(63.0 * ridge) * spot + 0.57 * bell((e + 0.013) * 116.0));
    dye += vec3f(0.79, 0.84, 0.98) * relief * bell(length(focus) * 28.0);
    dye *= 0.79 + 0.5 * u.y + 0.15 * halo;
    col *= 1.0 - 0.78 * relief * aa(length(u + vec2f(-0.032, 0.049)) - rim, w * 2.7);
    return mix(col, dye, aa(e, w));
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
