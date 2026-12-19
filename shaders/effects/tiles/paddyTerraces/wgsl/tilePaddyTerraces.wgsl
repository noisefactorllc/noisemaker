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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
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
    var q: vec2f = rot(p, -0.32) * 2.23 + travelAmount() * vec2f(0.0, 0.39);
    var slope: f32 = q.y + 0.58 * sin(1.42 * q.x + 0.4 * q.y) + 0.29 * cos(q.x * 2.73 - 0.54 * q.y) + 0.25 * fbm(q * 1.8);
    var levels: f32 = slope * 3.15;
    var id: f32 = floor(levels);
    var v: f32 = fract(levels);
    var x: f32 = q.x * 1.24 + noise2(vec2f(id, 3.3)) * 3.4 + q.y * 0.32;
    var seed: f32 = hash21(vec2i(floor(vec2f(floor(x), id))));
    var lip: f32 = min(min(v, 1.0 - v), 3.0 * abs(cell(x)));
    var boundary: f32 = 0.21 + 0.65 * shape + 0.34 * (seed - 0.5) + 0.21 * travelAmount() * cos(0.75 * id + 2.0 * t + 0.68 * sin(t - 0.44 * id + 1.83 * seed));
    var shine: f32 = pulse(q.x * 1.53 + q.y * 0.77 + seed + travelAmount() * 2.91 * cos(t + 0.54 * id - 0.87 * q.x));
    var sky: vec3f = mix(vec3f(0.09, 0.38, 0.42), vec3f(0.91, 0.87, 0.68), shine);
    sky *= 0.81 + 0.17 * noise2(q * vec2f(14.0, 59.0));
    var grass: vec3f = mix(vec3f(0.124, 0.292, 0.081), vec3f(0.58, 0.68, 0.25), seed);
    grass *= 0.62 + 0.45 * noise2(q * 49.0) + 0.14 * pulse(x * 81.0);
    sky += vec3f(0.79, 0.89, 0.75) * 0.41 * pow(shine, 7.0) * bell((v - boundary + 0.073) * 16.0);
    var col: vec3f = mix(grass, sky, smoothstep(0.086, 0.147, lip) * aa(v - boundary, 0.063));
    col *= 1.0 - relief * (0.69 * bell(v * 4.7) + 0.31 * bell(11.0 * lip));
    col += vec3f(0.93, 0.77, 0.45) * relief * 0.52 * bell((v - 0.94) * 31.0);
    col += vec3f(0.67, 0.92, 0.89) * relief * 0.34 * bell((v - 0.173) * 31.0) * shine;
    return col;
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
