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

const TAU: f32 = 6.28318530718;

const PI: f32 = 3.14159265359;
fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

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

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var press: f32 = cos(t - 0.93 * p.x + 0.51 * sin(2.0 * t + 1.19 * p.y));
    var a: f32 = 0.821 * travelAmount() * press * abs(press);
    var lengthSide: f32 = 1.0 / (cos(a) + abs(sin(a)));
    var x: vec2f = 2.72 * p * lengthSide;
    var id: vec2f = floor(x + vec2f(0.5));
    var col: vec3f = vec3f(0.018, 0.043, 0.066);
    var gap: f32 = length(wrap2(x - vec2f(0.5)));
    col += vec3f(0.073, 0.22, 0.36) * bell(39.0 * (gap - 0.214));
    var socket: vec2f = wrap2(x - vec2f(0.5));
    var link: f32 = box2(rot(socket, 0.5 * t + 0.74 * press), vec2f(0.117, 0.078));
    col += vec3f(0.72, 0.4, 0.16) * aa(link - 0.026, px() * 2.2);
    col *= 0.35 + 0.65 * smoothstep(0.056, 0.09, gap);
    var w: f32 = px() * 2.1;
    for (var i: i32 = 0; i < 4; i++) {
        var choice: vec2f = vec2f(fract(f32(i) * 0.5) * 2.0, floor(f32(i) * 0.5));
        var center: vec2f = id + sign(x - id) * choice;
        var parity: f32 = fract(0.5 * (center.x + center.y)) * 2.0;
        var q: vec2f = rot((x - center) / lengthSide, (2.0 * parity - 1.0) * a);
        var width: f32 = 0.039 + 0.069 * shape;
        var edge: f32 = box2(q, vec2f(0.489 - width)) - width;
        var inner: f32 = box2(q, vec2f(0.316 - width)) - width;
        var stud: f32 = length(abs(q) - vec2f(0.421)) - 0.043;
        var face: vec3f = mix(vec3f(0.83, 0.13, 0.036), vec3f(0.019, 0.29, 0.38), parity);
        face *= 0.68 + 0.24 * sin(2.0 * q.y + 2.0 * t + dot(center, vec2f(0.71, 0.42))) + 0.14 * hash21(vec2i(floor(center)));
        face += vec3f(0.98, 0.67, 0.22) * (0.79 * bell(67.0 * inner) + aa(stud, w));
        face *= 1.0 - relief * (0.91 * bell(41.0 * (inner + 0.039)) + 0.78 * bell(53.0 * (edge + 0.017)));
        face += vec3f(0.24, 0.26, 0.29) * relief * bell(8.0 * (q.y + q.x - 0.49 * cos(t + parity * PI)));
        face += vec3f(0.81, 0.71, 0.45) * relief * bell(91.0 * (edge + 0.048));
        col = mix(col, face, aa(edge, w));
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
