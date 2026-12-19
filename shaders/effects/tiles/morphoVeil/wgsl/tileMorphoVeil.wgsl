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
    var q: vec2f = rot(p, -0.21) * vec2f(5.8, 3.5);
    q += vec2f(0.18 * sin(q.y * 1.8 + 0.84 * travelAmount() * sin(t)) + 0.28 * travelAmount() * cos(1.26 * q.y - t), 0.17 * travelAmount() * sin(2.0 * t - 0.68 * q.x));
    var w: f32 = 4.8 * px();
    var col: vec3f = vec3f(0.026, 0.021, 0.08);
    for (var i: i32 = 0; i < 2; i++) {
        var row: f32 = floor(q.y) + f32(i);
        var c: f32 = q.x + 0.5 * row;
        var id: vec2f = vec2f(floor(c), row);
        var seed: f32 = hash21(vec2i(floor(id)));
        var flutter: f32 = sin(1.55 * id.x + 0.61 * row + 3.0 * t + seed);
        var u: vec2f = vec2f(fract(c) - 0.5, q.y - row);
        var edge: f32 = 0.43 + 0.11 * seed + 0.12 * travelAmount() * flutter;
        var notch: f32 = shape * 0.27 * bell(12.0 * u.x) + 0.053 * pulse(49.0 * u.x + seed);
        var d: f32 = max(abs(u.x) - 0.48 + 0.043 * (u.y + edge), notch + 0.79 * u.x * u.x - edge - u.y);
        var ribs: f32 = pulse(67.0 * u.x + 4.3 * u.x * u.y + 0.25 * sin(13.0 * u.y));
        var shine: f32 = 0.52 + 0.33 * sin(1.21 * id.x - 0.74 * row + seed * 1.8 + 2.3 * u.x + travelAmount() * 2.6 * sin(t * 2.0 + row * 0.49));
        var band: f32 = pulse(1.26 * q.x + 0.56 * q.y - 0.67 * travelAmount() * cos(2.0 * t));
        var dye: vec3f = mix(vec3f(0.161, 0.04, 0.244), vec3f(0.038, 0.34, 0.89), shine);
        dye = mix(dye, vec3f(0.07, 0.89, 0.94), smoothstep(0.55, 0.91, shine) * band);
        dye *= (0.60 + 0.37 * ribs + 0.17 * seed + 0.09 * noise2(q * 43.0)) * (1.0 - 0.72 * relief * smoothstep(0.19, 0.92, u.y));
        dye += vec3f(0.6, 0.98, 1.0) * relief * (0.39 * bell((shine - 0.84) * 21.0) * ribs + 0.19 * bell((d + 0.027) * 53.0));
        dye += vec3f(0.47, 0.46, 0.96) * relief * 0.22 * bell((d + 0.085) * 43.0) * band;
        col *= 1.0 - relief * 0.95 * bell(d * 7.2);
        dye = mix(dye, vec3f(0.026, 0.021, 0.08), smoothstep(0.77, 0.996, u.y));
        col = mix(col, dye, aa(d, w));
    }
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
